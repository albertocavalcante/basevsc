import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";

export const MAX_LINE_LENGTH = 16_384;

/**
 * Calls `onLine` for each non-empty line. Longer lines are cut, so a server
 * that never writes a newline cannot grow the extension host's memory.
 */
export function readLines(input: Readable, onLine: (line: string) => void): void {
  const decoder = new StringDecoder("utf8");
  let line = "";
  let truncated = false;

  const append = (text: string): void => {
    const room = MAX_LINE_LENGTH - line.length;
    line += text.slice(0, room);
    truncated ||= text.length > room;
  };
  const flush = (): void => {
    const text = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (text !== "") {
      onLine(truncated ? `${text} [truncated]` : text);
    }
    line = "";
    truncated = false;
  };
  const feed = (text: string): void => {
    let from = 0;
    for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", from)) {
      append(text.slice(from, at));
      flush();
      from = at + 1;
    }
    append(text.slice(from));
  };

  input.on("data", (chunk: Buffer | string) => {
    feed(typeof chunk === "string" ? chunk : decoder.write(chunk));
  });
  // "close" also covers a stream that is destroyed before it ends.
  input.once("close", () => {
    feed(decoder.end());
    flush();
  });
  input.on("error", () => {
    // The process exit reports the failure; a broken log pipe adds nothing.
  });
}
