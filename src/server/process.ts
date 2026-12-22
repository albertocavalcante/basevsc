import {
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
  execFile,
  spawn,
} from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import type { Readable, Writable } from "node:stream";

/** How to run the server. It must speak the protocol over stdin and stdout. */
export interface LaunchSpec {
  /** An absolute path, or a bare name to look up on PATH. Never run through a shell. */
  readonly command: string;
  /** Passed as they are. Unlike vscode-languageclient, `--stdio` is not added. */
  readonly args?: readonly string[];
  /** Replaces the whole environment. Defaults to the extension host's. */
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  /**
   * Defaults to a directory outside the workspace, so files in an untrusted
   * folder cannot influence the server. Must exist when given.
   */
  readonly cwd?: string;
}

export interface ProcessExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  /** Set when the process could not be created. */
  readonly error?: Error;
}

export interface ServerProcess {
  readonly pid: number | undefined;
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  /** Ask the server and its children to exit. Does nothing once it is gone. */
  readonly terminate: () => void;
  /** Kill the server and its children outright. Does nothing once it is gone. */
  readonly kill: () => void;
}

/** Starts a process. `onExit` is called exactly once, and never before this returns. */
export type SpawnServer = (spec: LaunchSpec, onExit: (exit: ProcessExit) => void) => ServerProcess;

/** How long to keep reading a dead server's last log lines if a child still holds the pipe. */
const STDERR_DRAIN_MS = 500;

/**
 * The error is the same when a script exists but its interpreter does not. For
 * a bare name, which was looked up on PATH, there is no telling which it was.
 */
export function isMissing(command: string, { error }: ProcessExit): boolean {
  const notFound = error !== undefined && "code" in error && error.code === "ENOENT";
  return notFound && !(isAbsolute(command) && existsSync(command));
}

export function describeExit(exit: ProcessExit): string {
  if (exit.error !== undefined) {
    return `could not be started: ${exit.error.message}`;
  }
  return exit.signal === null
    ? `exited with code ${String(exit.code)}`
    : `was ended by ${exit.signal}`;
}

function checkCommand(command: string): void {
  if (!isAbsolute(command) && basename(command) !== command) {
    throw new Error(`The server command must be an absolute path or a bare name, not "${command}"`);
  }
}

function workingDirectory(chosen: string | undefined, fallback: string): string {
  if (chosen === undefined) {
    mkdirSync(fallback, { recursive: true });
    return fallback;
  }
  if (!existsSync(chosen)) {
    // Node would report that the command does not exist.
    throw new Error(`The server's working directory does not exist: ${chosen}`);
  }
  return chosen;
}

function startChild(spec: LaunchSpec, defaultCwd: string): ChildProcessWithoutNullStreams {
  checkCommand(spec.command);
  const child: ChildProcess = spawn(spec.command, [...(spec.args ?? [])], {
    cwd: workingDirectory(spec.cwd, defaultCwd),
    env: spec.env ?? process.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    // On POSIX this gives the server its own process group, so signals also
    // reach the children of a wrapper script. On Windows it would open a console.
    detached: process.platform !== "win32",
  });
  if (!hasPipes(child)) {
    child.on("error", () => undefined);
    throw new Error("Could not create pipes to the server process");
  }
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    // Writing to a server that just died must not crash the extension host.
    stream.on("error", () => undefined);
  }
  return child;
}

/** Node leaves the pipes out when it has no file descriptors left. */
function hasPipes(child: ChildProcess): child is ChildProcessWithoutNullStreams {
  return Boolean(child.stdin && child.stdout && child.stderr);
}

export function createSpawner(defaultCwd: string): SpawnServer {
  return (spec, onExit) => {
    const child = startChild(spec, defaultCwd);
    const { stdin, stdout, stderr } = child;
    let gone = false;
    const exited = (exit: ProcessExit): void => {
      if (gone) {
        return;
      }
      if (child.pid !== undefined) {
        signalTree(child, child.pid, "SIGKILL"); // Children that outlived it.
      }
      gone = true;
      stdin.destroy();
      stdout.destroy();
      const drained = setTimeout(() => {
        stderr.destroy();
      }, STDERR_DRAIN_MS);
      stderr.once("close", () => {
        clearTimeout(drained);
      });
      onExit(exit);
    };
    child.once("exit", (code, signal) => {
      exited({ code, signal });
    });
    child.on("error", (error) => {
      // Also emitted when a signal cannot be delivered; the process is alive then.
      if (child.pid === undefined) {
        exited({ code: null, signal: null, error });
      }
    });

    const signal = (name: "SIGTERM" | "SIGKILL"): void => {
      if (!gone && child.pid !== undefined) {
        signalTree(child, child.pid, name);
      }
    };
    return {
      pid: child.pid,
      stdin,
      stdout,
      stderr,
      terminate: () => {
        signal("SIGTERM");
      },
      kill: () => {
        signal("SIGKILL");
      },
    };
  };
}

function signalTree(child: ChildProcess, pid: number, name: "SIGTERM" | "SIGKILL"): void {
  if (process.platform === "win32") {
    if (child.exitCode !== null || child.signalCode !== null) {
      return; // taskkill finds children through their parent, which is gone.
    }
    // Windows has no signal a console process can handle, so both are forceful.
    execFile("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true }, (error) => {
      if (error !== null) {
        child.kill();
      }
    });
    return;
  }
  try {
    process.kill(-pid, name);
  } catch {
    // Nothing left in the group.
  }
}
