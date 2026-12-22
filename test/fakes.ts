import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import type { LogOutputChannel } from "vscode";
import type { Log } from "../src/server/log.ts";
import type { LaunchSpec, ProcessExit, ServerProcess } from "../src/server/process.ts";
import { type Connection, ServerRuntime } from "../src/server/runtime.ts";

export const silentLog: Log = {
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/**
 * Collects everything but debug lines, which report expected trouble. `closeLog` makes every
 * write fail, like the log channel of a deactivated extension.
 */
export function recordingLog(): { lines: string[]; log: LogOutputChannel; closeLog: () => void } {
  const lines: string[] = [];
  let closed = false;
  const write = (message: string): void => {
    if (closed) {
      throw new Error("Channel has been closed");
    }
    lines.push(message);
  };
  const log = {
    logLevel: 3,
    onDidChangeLogLevel: () => ({ dispose: () => undefined }),
    trace: write,
    debug: () => undefined,
    info: write,
    warn: write,
    error: write,
    append: write,
    appendLine: write,
  } as unknown as LogOutputChannel;
  const closeLog = (): void => {
    closed = true;
  };
  return { lines, log, closeLog };
}

/** A promise that the test settles. */
class Answer<T> {
  readonly promise: Promise<T>;
  resolve!: (value: T) => void;
  reject!: (error: Error) => void;
  pending = true;

  constructor() {
    this.promise = new Promise((resolve, reject) => {
      this.resolve = (value): void => {
        this.pending = false;
        resolve(value);
      };
      this.reject = (error): void => {
        this.pending = false;
        reject(error);
      };
    });
  }
}

export class FakeProcess implements ServerProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly signals: ("terminate" | "kill")[] = [];
  alive = true;
  readonly pid: number;
  private readonly onExit: (exit: ProcessExit) => void;

  constructor(pid: number, onExit: (exit: ProcessExit) => void) {
    this.pid = pid;
    this.onExit = onExit;
  }

  terminate(): void {
    this.signals.push("terminate");
  }

  kill(): void {
    this.signals.push("kill");
  }

  exit(code: number | null = 1, signal: NodeJS.Signals | null = null): void {
    if (this.alive) {
      this.alive = false;
      this.onExit({ code, signal });
    }
  }
}

export class FakeConnection implements Connection {
  readonly initialized = new Answer<void>();
  shutdownAnswer: Answer<void> | undefined;
  readonly process: ServerProcess;
  readonly signal: AbortSignal;
  readonly lose: (detail: string) => void;

  constructor(process: ServerProcess, signal: AbortSignal, onLost: (detail: string) => void) {
    this.process = process;
    this.signal = signal;
    this.lose = onLost;
  }

  start(): Promise<void> {
    return this.initialized.promise;
  }

  shutdown(): Promise<void> {
    this.shutdownAnswer = new Answer<void>();
    return this.shutdownAnswer.promise;
  }
}

/** A runtime whose processes, connections and clock do only what a test tells them to. */
export class FakeWorld {
  readonly launches: Answer<LaunchSpec>[] = [];
  readonly processes: FakeProcess[] = [];
  readonly connections: FakeConnection[] = [];
  /** Timers armed and neither fired nor cancelled. */
  armed = 0;
  timer: { readonly ms: number; readonly fire: () => void } | undefined;
  /** Makes connecting to a new process fail. */
  connectError: Error | undefined;
  launchSignal: AbortSignal | undefined;
  startTimeoutSeconds: () => unknown = () => 30;
  log: Log = silentLog;

  readonly runtime = new ServerRuntime<FakeConnection>({
    launch: (signal) => {
      this.launchSignal = signal;
      const launch = new Answer<LaunchSpec>();
      this.launches.push(launch);
      return launch.promise;
    },
    spawn: (_spec, onExit) => {
      const process = new FakeProcess(this.processes.length + 1, onExit);
      this.processes.push(process);
      return process;
    },
    connect: (process, signal, onLost) => {
      if (this.connectError !== undefined) {
        throw this.connectError;
      }
      const connection = new FakeConnection(process, signal, onLost);
      this.connections.push(connection);
      return connection;
    },
    clock: (ms, callback) => {
      const timer = {
        ms,
        fire: (): void => {
          this.timer = undefined;
          this.armed -= 1;
          callback();
        },
      };
      this.timer = timer;
      this.armed += 1;
      return () => {
        if (this.timer === timer) {
          this.timer = undefined;
          this.armed -= 1;
        }
      };
    },
    log: {
      trace: (message) => {
        this.log.trace(message);
      },
      debug: (message) => {
        this.log.debug(message);
      },
      info: (message) => {
        this.log.info(message);
      },
      warn: (message) => {
        this.log.warn(message);
      },
      error: (message) => {
        this.log.error(message);
      },
    },
    startTimeoutSeconds: () => this.startTimeoutSeconds(),
  });

  get alive(): FakeProcess[] {
    return this.processes.filter((process) => process.alive);
  }

  /** Lets every settled promise run its callbacks. */
  async flush(): Promise<void> {
    await setImmediate();
  }

  async launch(): Promise<void> {
    this.launches.at(-1)?.resolve({ command: "server" });
    await this.flush();
  }

  /** Lets the newest server start successfully. */
  async becomeReady(): Promise<void> {
    await this.launch();
    this.connections.at(-1)?.initialized.resolve();
    await this.flush();
  }

  /** A well-behaved server and a passing clock, until nothing is in progress. */
  async cooperate(): Promise<void> {
    for (let i = 0; i < 50; i++) {
      await this.flush();
      const { state } = this.runtime;
      const { status } = state;
      const stuck = status === "failed" && state.reason === "stuck";
      if (status !== "starting" && status !== "stopping" && !stuck) {
        return;
      }
      const process = this.alive[0];
      const connection = this.connections.find((c) => c.process === process);
      if (status === "starting") {
        if (this.launches.at(-1)?.pending === true) {
          this.launches.at(-1)?.resolve({ command: "server" });
        } else if (connection?.initialized.pending === true) {
          connection.initialized.resolve();
        } else {
          this.timer?.fire();
        }
      } else if (process !== undefined) {
        connection?.shutdownAnswer?.resolve();
        process.exit(0);
      }
    }
    throw new Error(`Never settled: ${JSON.stringify(this.runtime.state)}`);
  }
}
