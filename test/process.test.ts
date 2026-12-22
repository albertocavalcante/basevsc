import { chmodSync, mkdirSync, realpathSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, type Stream } from "node:stream";
import { describe, expect, it } from "vitest";
import { MAX_LINE_LENGTH, readLines } from "../src/server/lines.ts";
import {
  createSpawner,
  isMissing,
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
    const spec = { command: "no-such-language-server" };
    const { server, exit } = launch(new Sandbox(context), spec);
    expect(server.pid).toBeUndefined();
    expect((await exit).error?.message).toContain("ENOENT");
    expect(isMissing(spec, (await exit).error)).toBe(true);
  });

  it.runIf(process.platform !== "win32")("knows a script from its interpreter", async (context) => {
    const sandbox = new Sandbox(context);
    const command = join(sandbox.directory, "script");
    writeFileSync(command, "#!/no/such/interpreter\n", { mode: 0o755 });
    const { exit } = launch(sandbox, { command });
    expect((await exit).error?.message).toContain("ENOENT");
    expect(isMissing({ command }, (await exit).error)).toBe(false);
  });

  it.runIf(process.platform !== "win32").for<[string, boolean, (bin: string) => void]>([
    [
      "an unreadable folder",
      true,
      (bin) => {
        chmodSync(bin, 0);
      },
    ],
    [
      "a file instead of a folder",
      true,
      (bin) => {
        rmdirSync(bin);
        writeFileSync(bin, "");
      },
    ],
    [
      "a folder with its name",
      true,
      (bin) => {
        mkdirSync(join(bin, "fake"));
      },
    ],
    [
      "a file that is not executable",
      false,
      (bin) => {
        writeFileSync(join(bin, "fake"), "");
      },
    ],
    [
      "a script without its interpreter",
      false,
      (bin) => {
        writeFileSync(join(bin, "fake"), "#!/no/such/interpreter\n", { mode: 0o755 });
      },
    ],
  ])("looks for a bare name on a PATH with %s", async ([, missing, prepare], context) => {
    const sandbox = new Sandbox(context);
    const bin = join(sandbox.directory, "bin");
    mkdirSync(bin);
    prepare(bin);
    const spec = { command: "fake", env: { PATH: `/usr/bin:${bin}` } };
    const error = await launchError(sandbox, spec);
    const result = isMissing(spec, error);
    chmodSync(bin, 0o700); // So that the sandbox can be removed.
    expect(error).toBeInstanceOf(Error);
    expect(result).toBe(missing);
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
