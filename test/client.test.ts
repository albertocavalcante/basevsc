/** The whole library with the real language client, against real processes. */
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterAll, describe, expect, it, type TestContext, vi } from "vitest";
import type { LogOutputChannel } from "vscode";
import {
  createLanguageServer,
  type LanguageServer,
  type LanguageServerOptions,
  type ServerSession,
  type ServerState,
} from "../src/server/index.ts";
import { canClosePipes, Sandbox } from "./processes.ts";

const { shown } = createRequire(import.meta.url)("./fake-vscode.cjs") as { shown: string[] };

interface Info {
  readonly pid: number;
  readonly cwd: string;
  readonly args: readonly string[];
}

/** `closeLog` makes every write fail, like the log channel of a deactivated extension. */
function setUp(
  context: TestContext,
  options: Partial<LanguageServerOptions> = {}
): {
  server: LanguageServer;
  sandbox: Sandbox;
  lines: string[];
  log: LogOutputChannel;
  closeLog: () => void;
} {
  const sandbox = new Sandbox(context);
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
    debug: write,
    info: write,
    warn: write,
    error: write,
    append: write,
    appendLine: write,
  } as unknown as LogOutputChannel;
  const storage = { fsPath: join(sandbox.directory, "storage") };
  const server = createLanguageServer({
    id: "fake",
    name: "Fake",
    context: { globalStorageUri: storage },
    log,
    startTimeoutSeconds: () => 20,
    launch: () => sandbox.server(),
    client: () => ({ documentSelector: [{ language: "fake" }] }),
    ...options,
  });
  context.onTestFinished(async () => {
    await server.dispose();
  });
  const closeLog = (): void => {
    closed = true;
  };
  return { server, sandbox, lines, log, closeLog };
}

function when(server: LanguageServer, matches: (state: ServerState) => boolean): Promise<void> {
  return new Promise((resolve) => {
    const listener = server.onDidChangeState((state) => {
      if (matches(state)) {
        listener.dispose();
        resolve();
      }
    });
  });
}

async function started(server: LanguageServer): Promise<void> {
  expect(await server.start()).toEqual({ status: "running" });
}

const info = (session: ServerSession | undefined): Promise<Info> =>
  session?.sendRequest<Info>("fake/info") ?? Promise.reject(new Error("not running"));

describe.concurrent("createLanguageServer", () => {
  afterAll(() => {
    // The library's own popups would report expected stops as errors.
    expect(shown).toEqual([]);
  });

  it("starts, answers requests and stops cleanly", async (context) => {
    const { server, sandbox, lines } = setUp(context);
    await started(server);
    expect(server.session?.initializeResult?.serverInfo?.version).toBe("1.2.3");
    const { cwd } = await info(server.session);
    expect(cwd).toBe(realpathSync(join(sandbox.directory, "storage")));
    expect(await server.stop()).toEqual({ status: "stopped" });
    expect(server.session).toBeUndefined();
    expect(lines).toContain("fake server started");
    expect(lines.join("\n")).not.toContain("did not shut down cleanly");
    await vi.waitFor(() => {
      expect(lines).toContain("fake server received shutdown");
      expect(lines).toContain("fake server received exit");
    });
    expect(await sandbox.survivors()).toEqual([]);
  });

  it("gives up on a server that never answers, even if it ignores SIGTERM", async (context) => {
    const sandbox = new Sandbox(context);
    const args = ["--initialize=hang", "--sigterm=ignore", "--eof=ignore", "--child"];
    const { server } = setUp(context, {
      startTimeoutSeconds: () => 5,
      launch: () => sandbox.server(...args),
    });
    expect(await server.start()).toMatchObject({ status: "failed", reason: "start-timeout" });
    expect(await sandbox.survivors()).toEqual([]);
  });

  it("restarts at once while a server hangs, and the latest request wins", async (context) => {
    let mode = "hang";
    const sandbox = new Sandbox(context);
    const { server } = setUp(context, { launch: () => sandbox.server(`--initialize=${mode}`) });
    const first = server.start();
    await sandbox.waitForPids(1);
    mode = "reply";
    const from = performance.now();
    const all = await Promise.all([first, server.restart(), server.restart()]);
    expect(all).toEqual([{ status: "running" }, { status: "running" }, { status: "running" }]);
    expect(performance.now() - from).toBeLessThan(10_000); // Half the start timeout.
    expect(sandbox.pids()).toHaveLength(2);
    await server.dispose();
    expect(await sandbox.survivors()).toEqual([]);
  });

  it.for([
    ["crash", "exited with code 3"],
    ["error", "refusing to initialize"],
    ["garbage", "connection failed"],
  ])("explains a start that fails: %s", async ([mode = "", message = ""], context) => {
    const sandbox = new Sandbox(context);
    const { server } = setUp(context, { launch: () => sandbox.server(`--initialize=${mode}`) });
    expect(await server.start()).toMatchObject({
      status: "failed",
      reason: "start-failed",
      message: expect.stringContaining(message) as string,
    });
    expect(await sandbox.survivors()).toEqual([]);
  });

  it("tells a missing server from one that fails", async (context) => {
    const { server } = setUp(context, { launch: () => ({ command: "no-such-language-server" }) });
    expect(await server.start()).toEqual({
      status: "failed",
      reason: "not-found",
      message: "Language server not found: no-such-language-server",
    });
  });

  it("reports a server that disappears after it worked", async (context) => {
    const sandbox = new Sandbox(context);
    let command = process.execPath;
    const { server } = setUp(context, { launch: () => ({ ...sandbox.server(), command }) });
    await started(server);
    command = join(sandbox.directory, "uninstalled");
    await server.session?.sendNotification("fake/crash");
    await vi.waitFor(() => {
      expect(server.state).toMatchObject({ status: "failed", reason: "not-found" });
    });
  });

  it("restarts after a crash with fresh arguments, handlers and start hooks", async (context) => {
    let launches = 0;
    const sandbox = new Sandbox(context);
    const { server } = setUp(context, {
      launch: () => sandbox.server(`--tag=${String(++launches)}`),
    });
    const hello: unknown[] = [];
    const sessions: ServerSession[] = [];
    server.onWillStart((session) =>
      session.onNotification("fake/hello", (p) => {
        hello.push(p);
      })
    );
    server.onDidStart((session) => sessions.push(session));
    await started(server);
    const before = await info(server.session);

    const again = when(server, (state) => state.status === "running");
    await server.session?.sendNotification("fake/crash");
    await again;
    const after = await info(server.session);
    expect(after.args).toContain("--tag=2");
    expect(hello).toEqual([{ pid: before.pid }, { pid: after.pid }]);
    expect(sessions.map((session) => session.signal.aborted)).toEqual([true, false]);
    await server.dispose();
    expect(await sandbox.survivors()).toEqual([]);
  });

  it.for(canClosePipes ? ["garbage", "close"] : ["garbage"])(
    "replaces a server whose connection breaks: %s",
    async (how, context) => {
      const { server, sandbox } = setUp(context);
      await started(server);
      const again = when(server, (state) => state.status === "running");
      await server.session?.sendNotification(`fake/${how}`);
      await again;
      const { pid } = await info(server.session);
      expect(sandbox.pids()).toHaveLength(2);
      expect(sandbox.pids().at(-1)).toBe(pid);
    }
  );

  it("stops restarting a server that keeps crashing", async (context) => {
    const { server, sandbox } = setUp(context);
    server.onDidStart((session) => session.sendNotification("fake/crash"));
    const failed = when(server, (state) => state.status === "failed");
    void server.start();
    await failed;
    expect(server.state).toMatchObject({ reason: "crash-limit" });
    expect(sandbox.pids()).toHaveLength(5);
    expect(await sandbox.survivors()).toEqual([]);
  });

  it("disposes a server that ignores everything within five seconds", async (context) => {
    const sandbox = new Sandbox(context);
    const args = ["--shutdown=hang", "--sigterm=ignore", "--eof=ignore", "--child"];
    const { server } = setUp(context, { launch: () => sandbox.server(...args) });
    await started(server);
    await sandbox.waitForPids(2);
    const from = performance.now();
    expect(await server.dispose()).toEqual({ status: "stopped" });
    expect(performance.now() - from).toBeLessThan(5_000);
    expect(await sandbox.survivors()).toEqual([]);
    expect(await server.start()).toEqual({ status: "stopped" });
  });

  it("announces extra client features and runs middleware", async (context) => {
    const seen: string[] = [];
    const { server } = setUp(context, {
      client: () => ({
        features: [
          {
            fillClientCapabilities: () => {
              seen.push("capabilities");
            },
            initialize: () => undefined,
            getState: () => ({ kind: "static" }),
            clear: () => undefined,
          },
        ],
        middleware: {
          sendRequest: (type, params, token, next) => {
            seen.push(typeof type === "string" ? type : type.method);
            return next(type, params, token);
          },
        },
      }),
    });
    await started(server);
    await info(server.session);
    expect(seen).toEqual(["capabilities", "fake/info"]);
  });

  it("passes exactly the arguments from launch, without adding --stdio", async (context) => {
    const sandbox = new Sandbox(context);
    const spec = sandbox.server("--tag=only");
    const { server } = setUp(context, { launch: () => spec });
    await started(server); // The fake server refuses arguments it does not know.
    expect((await info(server.session)).args).toEqual(spec.args?.slice(1));
    const strict = setUp(context, { launch: () => sandbox.server("--stdio") });
    expect(await strict.server.start()).toMatchObject({
      message: expect.stringContaining("exited with code 2") as string,
    });
  });

  describe.skipIf(process.platform === "win32")("behind a wrapper script without exec", () => {
    const stubborn = ["--sigterm=ignore", "--eof=ignore"];

    it("leaves nothing behind after a start that hangs", async (context) => {
      const sandbox = new Sandbox(context);
      const { server } = setUp(context, {
        startTimeoutSeconds: () => 5,
        launch: () => sandbox.wrapped("--initialize=hang", ...stubborn),
      });
      expect(await server.start()).toMatchObject({ reason: "start-timeout" });
      expect(sandbox.pids()).toHaveLength(2);
      expect(await sandbox.survivors()).toEqual([]);
    });

    it("leaves nothing behind when the server ignores shutdown and SIGTERM", async (context) => {
      const sandbox = new Sandbox(context);
      const { server } = setUp(context, {
        launch: () => sandbox.wrapped("--shutdown=hang", ...stubborn),
      });
      await started(server);
      expect(await server.stop()).toEqual({ status: "stopped" });
      expect(sandbox.pids()).toHaveLength(2);
      expect(await sandbox.survivors()).toEqual([]);
    });
  });

  it("rejects requests in flight when the server ignores shutdown", async (context) => {
    const sandbox = new Sandbox(context);
    const { server } = setUp(context, { launch: () => sandbox.server("--shutdown=hang") });
    await started(server);
    const outcome = server.session?.sendRequest("fake/hang").then(
      () => "answered",
      () => "rejected"
    );
    await info(server.session); // By now the server has the first request too.
    await server.stop();
    expect(await outcome).toBe("rejected");
  });

  it.for([
    ["during a start", "--initialize=hang"],
    ["when the server does not answer shutdown", "--shutdown=exit"],
  ])("survives a log channel that closes first, %s", async ([, arg = ""], context) => {
    const sandbox = new Sandbox(context);
    const { server, closeLog } = setUp(context, { launch: () => sandbox.server(arg) });
    const start = server.start();
    await sandbox.waitForPids(1);
    if (arg === "--shutdown=exit") {
      await start;
    }
    const disposal = server.dispose();
    closeLog(); // VS Code does this without waiting for `deactivate`.
    expect(await disposal).toEqual({ status: "stopped" });
    // An unhandled rejection would fail the whole test run.
    expect(await sandbox.survivors()).toEqual([]);
  });

  it("shuts down cleanly when the trace channel has closed", async (context) => {
    const trace = setUp(context); // Only for its log channel.
    const { server, lines } = setUp(context, {
      client: () => ({ traceOutputChannel: Object.assign(trace.log, { logLevel: 1 }) }),
    });
    await started(server);
    expect(trace.lines.join("\n")).toContain("initialize");
    trace.closeLog();
    expect(await server.stop()).toEqual({ status: "stopped" });
    expect(lines.join("\n")).not.toContain("did not shut down cleanly");
  });

  it.runIf(canClosePipes)("restarts a server that stops reading", async (context) => {
    const sandbox = new Sandbox(context);
    const { server } = setUp(context, { launch: () => sandbox.server("--eof=ignore") });
    await started(server);
    const { session } = server;
    const again = when(server, (state) => state.status === "running");
    await session?.sendNotification("fake/deaf");
    while (session?.signal.aborted === false) {
      await session.sendNotification("fake/unheard").catch(() => undefined);
      await setImmediate();
    }
    await again;
    expect(sandbox.pids()).toHaveLength(2);
    await server.dispose();
    expect(await sandbox.survivors()).toEqual([]);
  });

  it("reports client options that throw", async (context) => {
    const { server } = setUp(context, {
      client: () => {
        throw new Error("bad options");
      },
    });
    expect(await server.start()).toMatchObject({
      status: "failed",
      message: expect.stringContaining("bad options") as string,
    });
  });
});
