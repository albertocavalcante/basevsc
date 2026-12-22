import type { LogOutputChannel } from "vscode";
import {
  CloseAction,
  type DynamicFeature,
  ErrorAction,
  type ErrorHandler,
  LanguageClient,
  type LanguageClientOptions,
  type StaticFeature,
} from "vscode-languageclient/node";
import { tolerantLog } from "./log.ts";
import type { ServerProcess } from "./process.ts";
import type { Connection } from "./runtime.ts";

/** Options the runtime decides itself are left out. */
export type ClientOptions = Omit<
  LanguageClientOptions,
  | "connectionOptions"
  | "errorHandler"
  | "initializationFailedHandler"
  | "outputChannel"
  | "outputChannelName"
  | "stdioEncoding"
  | "stdioOptions"
> & {
  /** Extra protocol features, for example to announce experimental capabilities. */
  readonly features?: readonly (StaticFeature | DynamicFeature<unknown>)[];
};

/**
 * The protocol side of one server process. A restart creates a new session, so
 * use `LanguageServer.session` instead of keeping one.
 */
export type ServerSession = Pick<
  LanguageClient,
  | "code2ProtocolConverter"
  | "initializeResult"
  | "onNotification"
  | "onProgress"
  | "onRequest"
  | "protocol2CodeConverter"
  | "sendNotification"
  | "sendRequest"
> & {
  /**
   * Aborts when this server stops being usable, before the next one starts.
   * Listeners must not throw: Node reports that as an uncaught exception.
   */
  readonly signal: AbortSignal;
};

/**
 * Longer than the runtime ever waits. If the library gave up first, it would
 * ignore the process exit and never reject the requests still in flight.
 * Its timer keeps running after a clean stop, so it should not be much longer.
 */
const LIBRARY_STOP_TIMEOUT_MS = 10_000;

/** Leaves reporting lifecycle problems to the runtime, which knows which ones are expected. */
class QuietClient extends LanguageClient {
  private readonly signal: AbortSignal;

  constructor(
    id: string,
    name: string,
    process: ServerProcess,
    options: LanguageClientOptions,
    signal: AbortSignal
  ) {
    // Handing over streams instead of a command keeps the library from
    // restarting or killing the process behind the runtime's back.
    const streams = { reader: process.stdout, writer: process.stdin };
    super(id, name, () => Promise.resolve(streams), options);
    this.signal = signal;
  }

  override error(
    message: string,
    data?: unknown,
    showNotification: boolean | "force" = true
  ): void {
    if (this.signal.aborted && data !== undefined) {
      this.debug(message, data, false); // The library cannot reach a server that is going away.
    } else if (this.signal.aborted) {
      this.info(message, data, false); // Could be the last words of the server itself.
    } else {
      // The library uses "force" only for start, restart and connection problems.
      super.error(message, data, showNotification === "force" ? false : showNotification);
    }
  }
}

export interface ClientConnection extends Connection {
  readonly session: ServerSession;
}

export interface ClientSettings {
  readonly id: string;
  readonly name: string;
  readonly log: LogOutputChannel;
  readonly client: (session: ServerSession) => ClientOptions;
}

export function connectClient(
  settings: ClientSettings,
  process: ServerProcess,
  signal: AbortSignal,
  onLost: (detail: string) => void
): ClientConnection {
  const created: { client?: LanguageClient } = {};
  const session = createSession(signal, () => {
    if (created.client === undefined) {
      throw new Error("The session cannot be used until its client options are complete");
    }
    return created.client;
  });
  const { features = [], ...options } = settings.client(session);
  const client = new QuietClient(
    settings.id,
    settings.name,
    process,
    {
      ...options,
      ...(options.traceOutputChannel && {
        traceOutputChannel: tolerantLog(options.traceOutputChannel),
      }),
      outputChannel: tolerantLog(settings.log),
      errorHandler: reportLoss(onLost),
      // The library would otherwise show its own message for a failed start.
      initializationFailedHandler: () => false,
    },
    signal
  );
  created.client = client;
  for (const feature of features) {
    client.registerFeature(feature);
  }
  return {
    session,
    start: () => client.start(),
    shutdown: () => client.stop(LIBRARY_STOP_TIMEOUT_MS),
  };
}

/** Leaves the decision what to do about a broken connection to the runtime. */
function reportLoss(onLost: (detail: string) => void): ErrorHandler {
  return {
    error: (error, _message, count) => {
      // Only write errors have a count, and those also close the connection.
      if (count === undefined) {
        onLost(`the connection failed: ${error.message}`);
      }
      return { action: ErrorAction.Continue, handled: true };
    },
    closed: () => {
      onLost("the connection was closed");
      // The library's own message would say that the server will not be restarted.
      const message = "The connection to the language server was closed";
      return { action: CloseAction.DoNotRestart, handled: true, message };
    },
  };
}

type ClientMethod =
  "onNotification" | "onProgress" | "onRequest" | "sendNotification" | "sendRequest";

/** Exposes only what features need, so nothing outside can start or stop the client. */
function createSession(signal: AbortSignal, client: () => LanguageClient): ServerSession {
  // TypeScript cannot follow that this keeps the signature of the method.
  const forward = <M extends ClientMethod>(method: M): LanguageClient[M] =>
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    ((...args: unknown[]): unknown =>
      Reflect.apply(client()[method], client(), args)) as LanguageClient[M];
  return {
    signal,
    get initializeResult() {
      return client().initializeResult;
    },
    get code2ProtocolConverter() {
      return client().code2ProtocolConverter;
    },
    get protocol2CodeConverter() {
      return client().protocol2CodeConverter;
    },
    onNotification: forward("onNotification"),
    onProgress: forward("onProgress"),
    onRequest: forward("onRequest"),
    sendNotification: forward("sendNotification"),
    sendRequest: forward("sendRequest"),
  };
}
