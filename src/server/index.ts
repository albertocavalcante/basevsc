import type { Readable } from "node:stream";
import type { LogOutputChannel } from "vscode";
import {
  type ClientConnection,
  type ClientOptions,
  connectClient,
  type ServerSession,
} from "./client.ts";
import { systemClock } from "./clock.ts";
import { readLines } from "./lines.ts";
import { type Disposable, type Listener, Listeners } from "./listeners.ts";
import { type Log, tolerantLog } from "./log.ts";
import { createSpawner, type LaunchSpec } from "./process.ts";
import { ServerRuntime, type ServerState } from "./runtime.ts";

export type { ClientOptions, ServerSession } from "./client.ts";
export { readLines } from "./lines.ts";
export type { Disposable } from "./listeners.ts";
export type { Log } from "./log.ts";
export type { LaunchSpec } from "./process.ts";
export {
  DEFAULT_START_TIMEOUT_SECONDS,
  MAX_START_TIMEOUT_SECONDS,
  type ServerFailure,
  type ServerState,
} from "./runtime.ts";

export interface LanguageServerOptions {
  /**
   * The client library reads its trace verbosity from the setting
   * `<id>.trace.server`, but only while the level of the trace channel, `log` by
   * default, is Trace. "off" then means "messages".
   */
  readonly id: string;
  /** Shown to users. */
  readonly name: string;
  /** The extension context. The server runs in its storage directory by default. */
  readonly context: { readonly globalStorageUri: { readonly fsPath: string } };
  readonly log: LogOutputChannel;
  /**
   * How long a server may take from `launch` to answering `initialize`. Read
   * for every start, capped at MAX_START_TIMEOUT_SECONDS; there is no "off".
   */
  readonly startTimeoutSeconds: () => unknown;
  /**
   * Decides how to run the server. Called for every start, including automatic
   * restarts after a crash, so it always sees current settings. Throw to fail
   * the start with that message.
   */
  readonly launch: (signal: AbortSignal) => LaunchSpec | Promise<LaunchSpec>;
  /** Creates the client options for one session, middleware included. */
  readonly client: (session: ServerSession) => ClientOptions;
  /** Logs the server's stderr. The default writes each line at info level. */
  readonly stderr?: (input: Readable, log: Log) => void;
}

/**
 * Requests never reject and the latest one wins. They resolve with the state
 * once nothing is in progress, so check `status` where the outcome matters.
 */
export interface LanguageServer {
  readonly state: ServerState;
  /** Only while the server is running. */
  readonly session: ServerSession | undefined;
  /**
   * Do not await this in `activate`: VS Code only calls `deactivate` once
   * activation has finished, so closing the window early would skip `dispose`.
   */
  readonly start: () => Promise<ServerState>;
  readonly stop: () => Promise<ServerState>;
  readonly restart: () => Promise<ServerState>;
  /** Stops the server for good. Return this from `deactivate`. */
  readonly dispose: () => Promise<ServerState>;
  readonly onDidChangeState: (listener: Listener<ServerState>) => Disposable;
  /** Runs before each server is initialized, to add handlers that miss nothing. */
  readonly onWillStart: (listener: Listener<ServerSession>) => Disposable;
  /** Runs after each successful start, including automatic restarts. */
  readonly onDidStart: (listener: Listener<ServerSession>) => Disposable;
}

export function createLanguageServer(options: LanguageServerOptions): LanguageServer {
  const { log } = options;
  const quietLog = tolerantLog(log);
  const willStart = new Listeners<ServerSession>();
  const runtime = new ServerRuntime<ClientConnection>({
    launch: options.launch,
    spawn: createSpawner(options.context.globalStorageUri.fsPath),
    connect: (process, signal, onLost) => {
      (options.stderr ?? logLines)(process.stderr, quietLog);
      const connection = connectClient(options, process, signal, onLost);
      willStart.notify(connection.session, quietLog);
      return connection;
    },
    clock: systemClock,
    log,
    startTimeoutSeconds: options.startTimeoutSeconds,
  });
  return {
    get state() {
      return runtime.state;
    },
    get session() {
      return runtime.connection?.session;
    },
    start: () => runtime.start(),
    stop: () => runtime.stop(),
    restart: () => runtime.restart(),
    dispose: () => runtime.dispose(),
    onDidChangeState: (listener) => runtime.onDidChangeState(listener),
    onWillStart: (listener) => willStart.add(listener),
    onDidStart: (listener) => runtime.onDidStart((connection) => listener(connection.session)),
  };
}

function logLines(input: Readable, log: Log): void {
  readLines(input, (line) => {
    log.info(line);
  });
}
