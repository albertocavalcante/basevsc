import { mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { type TestContext, vi } from "vitest";
import type { LaunchSpec } from "../src/server/process.ts";

const fakeServer = fileURLToPath(new URL("../src/server/testing/fake-server.ts", import.meta.url));

/** Node cannot close its own standard pipes on Windows. */
export const canClosePipes = process.platform !== "win32";

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A private directory that records every process the fake server starts in it. */
export class Sandbox {
  readonly directory = mkdtempSync(join(tmpdir(), "basevsc-"));
  private readonly pidFile = join(this.directory, "pids");

  /** Concurrent tests must register clean-up on their own context. */
  constructor({ onTestFinished }: Pick<TestContext, "onTestFinished">) {
    onTestFinished(async () => {
      // A failing test must not leave servers behind either.
      for (const pid of this.alive()) {
        process.kill(pid, "SIGKILL");
      }
      // Windows keeps the working directory of a killed process busy for a moment.
      await rm(this.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
  }

  server(...args: string[]): LaunchSpec {
    return { command: process.execPath, args: [fakeServer, `--pids=${this.pidFile}`, ...args] };
  }

  /** The same server behind a shell script that waits for it instead of using `exec`. */
  wrapped(...args: string[]): LaunchSpec {
    const { command, args: serverArgs = [] } = this.server(...args);
    const script = 'echo $$ >> "$0"; "$@"; exit $?';
    return { command: "/bin/sh", args: ["-c", script, this.pidFile, command, ...serverArgs] };
  }

  pids(): number[] {
    try {
      // The file is empty if a server was killed before it could write. That must
      // not become pid 0, which stands for the process group of the tests.
      return readFileSync(this.pidFile, "utf8").split("\n").filter(Boolean).map(Number);
    } catch {
      return [];
    }
  }

  private alive(): number[] {
    return this.pids().filter((pid) => isAlive(pid));
  }

  async waitForPids(count: number): Promise<void> {
    await vi.waitFor(
      () => {
        if (this.pids().length < count) {
          throw new Error(`Only ${String(this.pids().length)} of ${String(count)} started`);
        }
      },
      { timeout: 20_000 }
    );
  }

  /** The pids still alive, after giving the system a moment to reap them. */
  async survivors(): Promise<number[]> {
    if (this.pids().length === 0) {
      throw new Error("No server recorded its pid, so nothing is proven");
    }
    for (let i = 0; i < 40 && this.alive().length > 0; i++) {
      await setTimeout(25);
    }
    return this.alive();
  }
}
