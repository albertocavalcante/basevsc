import { chmodSync, mkdirSync, realpathSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, type Stream } from "node:stream";
import { describe, expect, it, type TestContext } from "vitest";
import { CommandNotFoundError } from "../src/server/command.ts";
import { MAX_LINE_LENGTH, readLines } from "../src/server/lines.ts";
import {
  createSpawner,
  type LaunchSpec,
  type ProcessExit,
  type ServerProcess,
} from "../src/server/process.ts";
import { canClosePipes, Sandbox } from "./processes.ts";

/** Windows has no signals: a process that was killed just has an exit code. */
const killed: ProcessExit =
  process.platform === "win32" ? { code: 1, signal: null } : { code: null, signal: "SIGKILL" };

function launch(
  sandbox: Sandbox,
  spec: LaunchSpec
): { server: ServerProcess; exit: Promise<ProcessExit> } {
  let exited!: (exit: ProcessExit) => void;
  const exit = new Promise<ProcessExit>((resolve) => {
    exited = resolve;
  });
  const server = createSpawner(join(sandbox.directory, "storage"))(spec, exited);
  return { server, exit };
}

/** Why the process could not be created, however Node reports that. */
async function launchError(sandbox: Sandbox, spec: LaunchSpec): Promise<unknown> {
  try {
    return (await launch(sandbox, spec).exit).error;
  } catch (error) {
    return error;
  }
}

/** Tries to start `fake` with `bin` as the last entry of PATH. */
async function lookUp(
  context: TestContext,
  prepare: (bin: string) => void,
  entry?: string
): Promise<unknown> {
  const sandbox = new Sandbox(context);
  const bin = join(sandbox.directory, "bin");
  mkdirSync(bin);
  prepare(bin);
  const env = { PATH: `/usr/bin:${entry ?? bin}` };
  const error = await launchError(sandbox, { command: "fake", env, cwd: sandbox.directory });
  chmodSync(bin, 0o700); // So that the sandbox can be removed.
  return error;
}

const addFile = (bin: string): void => {
  writeFileSync(join(bin, "fake"), "");
};
const addScript = (bin: string): void => {
  writeFileSync(join(bin, "fake"), "#!/no/such/interpreter\n", { mode: 0o755 });
};

function happened(stream: Stream, event: "close" | "data"): Promise<void> {
  return new Promise((resolve) => {
    stream.once(event, () => {
      resolve();
    });
  });
}

async function text(server: ServerProcess): Promise<string> {
  let output = "";
  server.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  await happened(server.stdout, "close");
  return output;
}

describe.concurrent("createSpawner", () => {
  it("reports a missing executable as an exit", async (context) => {
    const { server, exit } = launch(new Sandbox(context), { command: "no-such-language-server" });
    expect(server.pid).toBeUndefined();
    expect((await exit).error).toBeInstanceOf(CommandNotFoundError);
  });

  it.runIf(process.platform !== "win32")("knows a script from its interpreter", async (context) => {
    const sandbox = new Sandbox(context);
    const command = join(sandbox.directory, "script");
    writeFileSync(command, "#!/no/such/interpreter\n", { mode: 0o755 });
    expect(await launchError(sandbox, { command })).toMatchObject({ code: "ENOENT" });
  });

  describe.runIf(process.platform !== "win32")("a bare name that cannot be started", () => {
    it.for<[string, (bin: string) => void]>([
      [
        "an unreadable folder",
        (bin) => {
          chmodSync(bin, 0);
        },
      ],
      [
        "a file instead of a folder",
        (bin) => {
          rmdirSync(bin);
          writeFileSync(bin, "");
        },
      ],
      [
        "a folder with its name",
        (bin) => {
          mkdirSync(join(bin, "fake"));
        },
      ],
    ])("is missing if PATH has %s", async ([, prepare], context) => {
      expect(await lookUp(context, prepare)).toBeInstanceOf(CommandNotFoundError);
    });

    it.for<[string, string, (bin: string) => void, string?]>([
      ["is not executable", "EACCES", addFile],
      ["is not executable, in a relative folder", "EACCES", addFile, "bin"],
      ["lacks its interpreter", "ENOENT", addScript],
    ])("is there if its file %s", async ([, code, prepare, entry], context) => {
      expect(await lookUp(context, prepare, entry)).toMatchObject({ code });
    });

    it("is there if only the working directory is unusable", async (context) => {
      const sandbox = new Sandbox(context);
      const cwd = join(sandbox.directory, "locked");
      mkdirSync(cwd, { mode: 0 });
      const error = await launchError(sandbox, { command: "sh", env: {}, cwd });
      chmodSync(cwd, 0o700);
      expect(error).toMatchObject({ code: "EACCES" });
    });
  });

  it("refuses a relative path, which would depend on the working directory", (context) => {
    const sandbox = new Sandbox(context);
    expect(() => launch(sandbox, { command: "./bin/server" })).toThrow("absolute path");
  });

  it("blames a missing working directory, not the command", (context) => {
    const sandbox = new Sandbox(context);
    const cwd = join(sandbox.directory, "missing");
    expect(() => launch(sandbox, { ...sandbox.server(), cwd })).toThrow("working directory");
  });

  it.runIf(canClosePipes)("survives writing to a server that no longer reads", async (context) => {
    const { server, exit } = launch(new Sandbox(context), {
      command: process.execPath,
      args: ["-e", "require('fs').closeSync(0); console.log('closed'); setTimeout(() => {}, 9999)"],
    });
    await happened(server.stdout, "data");
    const failed = happened(server.stdin, "close");
    server.stdin.write("x");
    await failed; // Without a listener the error would fail the whole test run.
    server.kill();
    expect(await exit).toEqual(killed);
  });

  it("survives an error on stderr", async (context) => {
    const sandbox = new Sandbox(context);
    const { server, exit } = launch(sandbox, sandbox.server());
    server.stderr.destroy(new Error("broken pipe"));
    await happened(server.stderr, "close");
    server.kill();
    expect(await exit).toEqual(killed);
  });

  it("runs outside the workspace and with only the given environment", async (context) => {
    const sandbox = new Sandbox(context);
    const script =
      "process.stdout.write(JSON.stringify([process.cwd(), process.env.ONLY, process.env.HOME]), () => setTimeout(() => {}, 300))";
    const { server } = launch(sandbox, {
      command: process.execPath,
      args: ["-e", script],
      env: { ONLY: "this" },
    });
    expect(JSON.parse(await text(server))).toEqual([
      realpathSync(join(sandbox.directory, "storage")),
      "this",
      null,
    ]);
  });

  it("ends a server that handles SIGTERM", async (context) => {
    const sandbox = new Sandbox(context);
    const { server, exit } = launch(sandbox, sandbox.server());
    await sandbox.waitForPids(1);
    server.terminate();
    await exit;
    expect(await sandbox.survivors()).toEqual([]);
  });

  it("kills a server that ignores SIGTERM, with its child", async (context) => {
    const sandbox = new Sandbox(context);
    const { server, exit } = launch(sandbox, sandbox.server("--sigterm=ignore", "--child"));
    await sandbox.waitForPids(2);
    server.terminate();
    server.kill();
    expect(await exit).toEqual(killed);
    expect(await sandbox.survivors()).toEqual([]);
  });

  // On Windows this proves nothing: the library does not do it, and Node ends its own children.
  it.skipIf(process.platform === "win32")(
    "kills children that outlive the server",
    async (context) => {
      const sandbox = new Sandbox(context);
      const { server, exit } = launch(sandbox, sandbox.server("--child"));
      await sandbox.waitForPids(2);
      server.stdin.end();
      expect((await exit).code).toBe(0);
      expect(await sandbox.survivors()).toEqual([]);
    }
  );
});

function collect(...chunks: (string | Buffer)[]): Promise<string[]> {
  const input = new PassThrough();
  const lines: string[] = [];
  readLines(input, (line) => {
    lines.push(line);
  });
  for (const chunk of chunks) {
    input.write(chunk);
  }
  input.end();
  return new Promise((resolve) => {
    input.once("close", () => {
      resolve(lines);
    });
  });
}

it("does not take an empty pid file for a process", (context) => {
  const sandbox = new Sandbox(context);
  writeFileSync(join(sandbox.directory, "pids"), "");
  expect(sandbox.pids()).toEqual([]);
});

describe("readLines", () => {
  it("joins chunks, splits lines and keeps the last one", async () => {
    const euro = Buffer.from("€");
    expect(await collect("a\r\nb", "c\n\n", euro.subarray(0, 1), euro.subarray(1))).toEqual([
      "a",
      "bc",
      "€",
    ]);
  });

  it("cuts a line that never ends", async () => {
    const lines = await collect("x".repeat(MAX_LINE_LENGTH), "yyy", "\nnext\n");
    expect(lines).toEqual([`${"x".repeat(MAX_LINE_LENGTH)} [truncated]`, "next"]);
  });
});
