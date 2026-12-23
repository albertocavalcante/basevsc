/** What the command of a server may be, and whether it exists. */
import { existsSync, statSync } from "node:fs";
import { basename, delimiter, isAbsolute, resolve } from "node:path";
import type { LaunchSpec } from "./process.ts";

export function checkCommand(command: string): void {
  if (!isAbsolute(command) && basename(command) !== command) {
    throw new Error(`The server command must be an absolute path or a bare name, not "${command}"`);
  }
}

/** The error of a process that could not be created because its command does not exist. */
export class CommandNotFoundError extends Error {
  readonly command: string;

  constructor(command: string) {
    super(`${command} was not found`);
    this.command = command;
  }
}

/** Where a system without PATH looks for a bare name. */
const DEFAULT_PATH = "/usr/bin:/bin";

/**
 * Whether a process could not be created because its command does not exist.
 *
 * The error alone does not tell. A script whose interpreter is missing gives
 * ENOENT too, and on POSIX one unusable entry of PATH turns "not found" into
 * EACCES or ENOTDIR. So this looks for the file: one that exists has another
 * problem, which must stay visible. If a folder of PATH cannot be searched,
 * nothing can tell what is in there, and the command counts as missing.
 */
function isMissing(error: Error, { command, env = process.env }: LaunchSpec, cwd: string): boolean {
  const code = spawnErrorCode(error);
  if (isAbsolute(command)) {
    return code === "ENOENT" && !existsSync(command);
  }
  if (process.platform === "win32") {
    return code === "ENOENT"; // Windows skips unusable entries and also tries extensions.
  }
  const folders = (env["PATH"] ?? DEFAULT_PATH).split(delimiter);
  return (
    (code === "ENOENT" || code === "EACCES" || code === "ENOTDIR") &&
    !folders.some((folder) => isFile(resolve(cwd, folder, command)))
  );
}

/** Replaces the error of a failed spawn if the real reason is that the command does not exist. */
export function explainSpawnError(error: Error, spec: LaunchSpec, cwd: string): Error {
  return isMissing(error, spec, cwd) ? new CommandNotFoundError(spec.command) : error;
}

/** Other errors, for example from creating the working directory, say nothing about the command. */
function spawnErrorCode(error: Error): unknown {
  const isSpawnError = "syscall" in error && String(error.syscall).startsWith("spawn");
  return isSpawnError && "code" in error ? error.code : undefined;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
