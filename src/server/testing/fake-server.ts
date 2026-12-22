/**
 * A language server that misbehaves on request. It has no dependencies and
 * runs as its own process, so tests exercise real pipes and signals.
 *
 *   --initialize=reply|hang|error|crash|garbage
 *   --shutdown=reply|hang|exit
 *   --sigterm=exit|ignore
 *   --eof=exit|ignore       what to do when stdin closes
 *   --child                 also start a child that ignores SIGTERM
 *   --tag=TEXT              ignored; tells launches apart
 *   --pids=FILE             append the pid of every process started
 *
 * Like many real servers, it exits when it is given any other argument.
 */
import { spawn } from "node:child_process";
import { appendFileSync, closeSync } from "node:fs";

interface Message {
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: unknown;
}

const args = process.argv.slice(2);

function option(name: string, fallback: string): string {
  const prefix = `--${name}=`;
  return args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length) ?? fallback;
}

function send(message: object): void {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  process.stdout.write(`Content-Length: ${String(Buffer.byteLength(body))}\r\n\r\n${body}`);
}

function recordPid(pid: number | undefined): void {
  const file = option("pids", "");
  if (file !== "" && pid !== undefined) {
    appendFileSync(file, `${String(pid)}\n`);
  }
}

function initialize(id: Message["id"]): void {
  switch (option("initialize", "reply")) {
    case "hang":
      return;
    case "crash":
      return process.exit(3);
    case "garbage":
      process.stdout.write("this is not the protocol\r\n\r\n");
      return;
    case "error":
      send({ id, error: { code: -32_603, message: "refusing to initialize" } });
      return;
    default:
      send({ id, result: { capabilities: {}, serverInfo: { name: "fake", version: "1.2.3" } } });
  }
}

function shutdown(id: Message["id"]): void {
  switch (option("shutdown", "reply")) {
    case "reply":
      send({ id, result: null });
      break;
    case "exit":
      return process.exit(4);
    default: // Hang.
  }
}

function handle(message: Message): void {
  const { id, method, params } = message;
  if (method === undefined) {
    return; // A response, and this server never asks for one.
  }
  if (method === "shutdown" || method === "exit") {
    process.stderr.write(`fake server received ${method}\n`);
  }
  switch (method) {
    case "initialize":
      initialize(id);
      break;
    case "initialized":
      send({ method: "fake/hello", params: { pid: process.pid } });
      break;
    case "shutdown":
      shutdown(id);
      break;
    case "exit":
      if (option("shutdown", "reply") === "reply") {
        process.exit(0);
      }
      break;
    case "fake/crash":
      return process.exit(3);
    case "fake/close":
      closeSync(1); // The process stays alive without a connection.
      break;
    case "fake/deaf":
      process.stdin.destroy();
      closeSync(0); // Node itself leaves this one open.
      break;
    case "fake/hang":
      break;
    case "fake/garbage":
      process.stdout.write("this is not the protocol\r\n\r\n");
      break;
    case "fake/info":
      send({ id, result: { pid: process.pid, cwd: process.cwd(), args, params } });
      break;
    default:
      if (id !== undefined) {
        send({ id, error: { code: -32_601, message: `Unknown method ${method}` } });
      }
  }
}

function readMessages(onMessage: (message: Message) => void): void {
  let buffer = Buffer.alloc(0);
  process.stdin.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        return;
      }
      const header = buffer.subarray(0, headerEnd).toString("ascii");
      const start = headerEnd + 4;
      const end = start + Number(/Content-Length: (\d+)/iu.exec(header)?.[1]);
      if (buffer.length < end) {
        return;
      }
      const body = buffer.subarray(start, end).toString("utf8");
      buffer = buffer.subarray(end);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Sent by our own client.
      onMessage(JSON.parse(body) as Message);
    }
  });
}

const known = /^--(?:child|(?:initialize|shutdown|sigterm|eof|tag|pids)=.*)$/u;
const unknown = args.filter((arg) => !known.test(arg));
if (unknown.length > 0) {
  process.stderr.write(`fake server does not know ${unknown.join(" ")}\n`);
  process.exit(2);
}
recordPid(process.pid);
process.stderr.write("fake server started\n");
process.on("SIGTERM", () => {
  if (option("sigterm", "exit") === "exit") {
    process.exit(0);
  }
});
process.stdin.on("close", () => {
  if (option("eof", "exit") === "exit") {
    process.exit(0);
  }
});
// Without this, Node would exit by itself once stdin closes.
setInterval(() => undefined, 60_000);
if (args.includes("--child")) {
  const child = spawn(
    process.execPath,
    ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 60000)"],
    { stdio: ["ignore", "inherit", "inherit"] }
  );
  recordPid(child.pid);
}
readMessages(handle);
