import type { Clock } from "./clock.ts";
import {
  type Effect,
  type FailureReason,
  initialState,
  isSettled,
  type LifecycleEvent,
  MAX_AUTOMATIC_RESTARTS,
  type State,
  step,
  type Timer,
} from "./lifecycle.ts";
import { type Disposable, Listeners } from "./listeners.ts";
import { describeError, type Log, tolerantLog } from "./log.ts";
import {
  describeExit,
  isMissing,
  type LaunchSpec,
  type ProcessExit,
  type ServerProcess,
  type SpawnServer,
} from "./process.ts";

export type ServerFailure =
  | FailureReason
  /** The command does not exist. */
  | "not-found"
  /** The process is still alive after being killed. */
  | "stuck";

export type ServerState =
  | { readonly status: "stopped" | "starting" | "running" | "stopping" }
  | {
      readonly status: "failed";
      readonly reason: ServerFailure;
      readonly message: string;
    };

/** The protocol side of one server process. */
export interface Connection {
  /** Resolves once the server has answered `initialize`. */
  readonly start: () => Promise<void>;
  /** Politely asks the server to exit. Only called after `start` resolved. */
  readonly shutdown: () => Promise<void>;
}

export interface RuntimeOptions<C extends Connection> {
  /**
   * Decides how to run the server. Called for every start, including automatic
   * restarts, so it always sees current settings. Counts towards the start
   * timeout. `signal` aborts when the result is no longer needed;
   * its listeners must not throw.
   */
  readonly launch: (signal: AbortSignal) => LaunchSpec | Promise<LaunchSpec>;
  /**
   * Creates the connection to one server process. `signal` aborts when that
   * server stops being usable; `onLost` reports a connection that broke.
   */
  readonly connect: (
    process: ServerProcess,
    signal: AbortSignal,
    onLost: (detail: string) => void
  ) => C;
  readonly spawn: SpawnServer;
  readonly clock: Clock;
  readonly log: Log;
  /** Read for every start. Values that are not positive numbers use the default. */
  readonly startTimeoutSeconds: () => unknown;
}

export const DEFAULT_START_TIMEOUT_SECONDS = 30;
export const MAX_START_TIMEOUT_SECONDS = 600;

/**
 * VS Code gives `deactivate` about five seconds, so stopping a server that
 * ignores everything must take less than that in total.
 */
export const STOP_TIMEOUTS_MS = { shutdown: 2_000, terminate: 1_000, kill: 1_000 } as const;
/** Running this long clears the automatic restart count. */
export const STABLE_MS = 180_000;

function isSameState(a: ServerState, b: ServerState): boolean {
  return a.status === "failed" && b.status === "failed"
    ? a.reason === b.reason
    : a.status === b.status;
}

/** One server process and everything that belongs to it. */
interface Generation<C> {
  readonly gen: number;
  readonly ended: AbortController;
  process: ServerProcess | undefined;
  connection: C | undefined;
  /** Why it stopped working, for the failure message. */
  readonly problems: string[];
  /** The signals we sent to end the process. */
  readonly sent: NodeJS.Signals[];
  /** The command, if it does not exist. */
  missingCommand: string | undefined;
}

export function startTimeoutMs(seconds: unknown): number {
  const valid = typeof seconds === "number" && seconds > 0;
  return (
    Math.min(valid ? seconds : DEFAULT_START_TIMEOUT_SECONDS, MAX_START_TIMEOUT_SECONDS) * 1000
  );
}

/**
 * Performs the effects of the pure lifecycle and turns their results into
 * events. All decisions are in lifecycle.ts; keep it that way.
 */
export class ServerRuntime<C extends Connection> {
  private readonly options: RuntimeOptions<C>;
  private readonly log: Log;
  private lifecycle: State = initialState;
  private current: Generation<C> | undefined;
  private cancelTimer: () => void = () => undefined;
  private timeoutMs = 0;
  private reported: ServerState = { status: "stopped" };
  private readonly queue: LifecycleEvent[] = [];
  private draining = false;
  private waiters: (() => void)[] = [];
  private readonly stateListeners = new Listeners<ServerState>();
  private readonly startListeners = new Listeners<C>();

  constructor(options: RuntimeOptions<C>) {
    this.options = options;
    this.log = tolerantLog(options.log);
  }

  get state(): ServerState {
    return this.reported;
  }

  /** The connection to the running server, if there is one. */
  get connection(): C | undefined {
    return this.lifecycle.phase === "running" ? this.current?.connection : undefined;
  }

  /**
   * The requests below never reject. They resolve with the state once nothing
   * is in progress, which reflects a newer request if there was one.
   */
  start(): Promise<ServerState> {
    return this.request("start");
  }

  stop(): Promise<ServerState> {
    return this.request("stop");
  }

  /** Replaces the server, also one that is still starting. The latest request wins. */
  restart(): Promise<ServerState> {
    return this.request("restart");
  }

  /** Stops the server for good. Later requests do nothing. */
  dispose(): Promise<ServerState> {
    return this.request("dispose");
  }

  onDidChangeState(listener: (state: ServerState) => unknown): Disposable {
    return this.stateListeners.add(listener);
  }

  /** Runs after every successful start, including automatic restarts. */
  onDidStart(listener: (connection: C) => unknown): Disposable {
    return this.startListeners.add(listener);
  }

  private request(type: "start" | "stop" | "restart" | "dispose"): Promise<ServerState> {
    this.dispatch({ type });
    return new Promise((resolve) => {
      const settled = (): void => {
        resolve(this.state);
      };
      if (!this.draining && isSettled(this.lifecycle.phase)) {
        settled();
      } else {
        this.waiters.push(settled);
      }
    });
  }

  /** Events raised while handling another one wait their turn. */
  private dispatch(event: LifecycleEvent): void {
    this.queue.push(event);
    if (this.draining) {
      return;
    }
    this.draining = true;
    for (let next = this.queue.shift(); next !== undefined; next = this.queue.shift()) {
      this.handle(next);
    }
    this.draining = false;
    if (isSettled(this.lifecycle.phase)) {
      const waiters = this.waiters;
      this.waiters = [];
      for (const settled of waiters) {
        settled();
      }
    }
  }

  private handle(event: LifecycleEvent): void {
    const before = this.lifecycle;
    const stateBefore = this.state;
    const [after, effects] = step(before, event);
    this.lifecycle = after;
    if (after.phase !== before.phase) {
      // Fixed until the next phase: late events would only add noise to a failure message.
      this.reported = this.describe(after);
    }
    if (after.gen !== before.gen && after.crashes > 0) {
      this.log.warn(`Restarting the language server: ${this.problems()}`);
    }
    const usable = after.phase === "starting" || after.phase === "running";
    if (this.current !== undefined && (!usable || after.gen !== this.current.gen)) {
      this.current.ended.abort();
    }
    for (const effect of effects) {
      this.perform(effect);
    }
    if (!isSameState(this.state, stateBefore) || after.gen !== before.gen) {
      this.report();
    }
  }

  private report(): void {
    const { state } = this;
    if (state.status === "failed") {
      this.log.error(state.message);
    } else {
      this.log.info(`Language server: ${state.status}`);
    }
    this.stateListeners.notify(state, this.log);
    const { connection } = this;
    if (connection !== undefined) {
      this.startListeners.notify(connection, this.log);
    }
  }

  private perform(effect: Effect): void {
    switch (effect.type) {
      case "spawn":
        this.spawn(effect.gen);
        break;
      case "shutdown":
        this.shutdown();
        break;
      case "terminate":
      case "kill":
        this.end(effect.type);
        break;
      case "arm":
        this.arm(effect.gen, effect.timer);
        break;
      case "disarm":
        this.cancelTimer();
        break;
    }
  }

  private spawn(gen: number): void {
    const generation: Generation<C> = {
      gen,
      ended: new AbortController(),
      process: undefined,
      connection: undefined,
      problems: [],
      sent: [],
      missingCommand: undefined,
    };
    this.current = generation;
    this.bringUp(generation).then(
      () => {
        this.dispatch({ type: "ready", gen });
      },
      (error: unknown) => {
        generation.problems.push(describeError(error));
        // Without a process there is no exit to wait for.
        this.dispatch({ type: generation.process === undefined ? "exited" : "broken", gen });
      }
    );
  }

  private async bringUp(generation: Generation<C>): Promise<void> {
    const { gen, ended } = generation;
    const spec = await this.options.launch(ended.signal);
    if (ended.signal.aborted) {
      return; // Already reported as gone, so nothing may be spawned any more.
    }
    const noteMissing = (error: unknown): void => {
      if (isMissing(spec, error)) {
        generation.missingCommand = spec.command;
      }
    };
    try {
      generation.process = this.options.spawn(spec, (exit) => {
        noteMissing(exit.error);
        this.exited(generation, exit);
      });
    } catch (error) {
      noteMissing(error); // Node reports some spawn errors by throwing.
      throw error;
    }
    generation.connection = this.options.connect(generation.process, ended.signal, (detail) => {
      generation.problems.push(detail);
      this.dispatch({ type: "broken", gen });
    });
    await generation.connection.start();
  }

  private exited(generation: Generation<C>, exit: ProcessExit): void {
    // Being ended by our own signal explains nothing.
    if (exit.signal === null || !generation.sent.includes(exit.signal)) {
      generation.problems.push(describeExit(exit));
    }
    this.dispatch({ type: "exited", gen: generation.gen });
  }

  private shutdown(): void {
    const generation = this.current;
    generation?.connection?.shutdown().catch((error: unknown) => {
      this.log.warn(`Language server did not shut down cleanly: ${describeError(error)}`);
      this.dispatch({ type: "broken", gen: generation.gen });
    });
  }

  private end(how: "terminate" | "kill"): void {
    const generation = this.current;
    if (generation === undefined) {
      return;
    }
    if (generation.process === undefined) {
      this.dispatch({ type: "exited", gen: generation.gen }); // Cancelled during `launch`.
    } else {
      generation.sent.push(how === "terminate" ? "SIGTERM" : "SIGKILL");
      generation.process[how]();
    }
  }

  private arm(gen: number, timer: Timer): void {
    this.cancelTimer();
    this.cancelTimer = this.options.clock(this.duration(timer), () => {
      this.dispatch({ type: "deadline", gen, timer });
    });
  }

  private duration(timer: Timer): number {
    if (timer === "start") {
      this.timeoutMs = this.startTimeout();
      return this.timeoutMs;
    }
    return timer === "stable" ? STABLE_MS : STOP_TIMEOUTS_MS[timer];
  }

  private startTimeout(): number {
    try {
      return startTimeoutMs(this.options.startTimeoutSeconds());
    } catch (error) {
      this.log.warn(`Reading the start timeout failed: ${describeError(error)}`);
      return startTimeoutMs(undefined);
    }
  }

  private describe({ phase, failure }: State): ServerState {
    switch (phase) {
      case "stopped":
      case "starting":
      case "running":
        return { status: phase };
      case "shutting-down":
      case "terminating":
      case "killing":
        return { status: "stopping" };
      case "failed":
      case "stuck": {
        const reason = this.failureReason(phase, failure);
        return { status: "failed", reason, message: this.explain(reason) };
      }
    }
  }

  private failureReason(
    phase: "failed" | "stuck",
    failure: FailureReason | undefined
  ): ServerFailure {
    // A stuck server may also have a failure, but being stuck matters more.
    if (phase === "stuck" || failure === undefined) {
      return "stuck";
    }
    return this.current?.missingCommand === undefined ? failure : "not-found";
  }

  /** What went wrong with the current process, in the order it was noticed. */
  private problems(): string {
    return [...new Set(this.current?.problems)].join("; ");
  }

  private explain(reason: ServerFailure): string {
    switch (reason) {
      case "start-timeout":
        return `Language server did not start within ${String(this.timeoutMs / 1000)} seconds`;
      case "not-found":
        return `Language server not found: ${String(this.current?.missingCommand)}`;
      case "start-failed":
        return `Language server failed to start: ${this.problems()}`;
      case "stuck":
        return `Language server process ${String(this.current?.process?.pid)} could not be killed`;
      case "crash-limit":
        return `Language server failed ${String(MAX_AUTOMATIC_RESTARTS + 1)} times in a row: ${this.problems()}`;
    }
  }
}
