import { describe, expect, it } from "vitest";
import { startTimeoutMs } from "../src/server/runtime.ts";
import { FakeWorld, silentLog } from "./fakes.ts";

function fail(): never {
  throw new Error("Channel has been closed");
}

describe("ServerRuntime", () => {
  it("launches again for a restart after a crash", async () => {
    const world = new FakeWorld();
    const started: number[] = [];
    world.runtime.onDidStart((connection) => started.push(connection.process.pid ?? 0));
    const start = world.runtime.start();
    await world.becomeReady();
    expect(await start).toEqual({ status: "running" });

    world.processes[0]?.exit();
    await world.becomeReady();
    expect(world.launches).toHaveLength(2);
    expect(started).toEqual([1, 2]);
  });

  it("does not spawn when cancelled during launch, even if launch never ends", async () => {
    const world = new FakeWorld();
    const start = world.runtime.start();
    expect(await world.runtime.stop()).toEqual({ status: "stopped" });
    expect(await start).toEqual({ status: "stopped" });
    expect(world.launchSignal?.aborted).toBe(true);
    await world.launch();
    expect(world.processes).toEqual([]);
  });

  it("fails the start with the message that launch threw", async () => {
    const world = new FakeWorld();
    const start = world.runtime.start();
    world.launches[0]?.reject(new Error("Java 17 is required"));
    expect(await start).toMatchObject({
      status: "failed",
      reason: "start-failed",
      message: expect.stringContaining("Java 17 is required") as string,
    });
  });

  it("ends the process when connecting to it fails", async () => {
    const world = new FakeWorld();
    world.connectError = new Error("bad options");
    const start = world.runtime.start();
    await world.launch();
    expect(world.processes[0]?.signals).toEqual(["terminate"]);
    world.processes[0]?.exit();
    expect(await start).toMatchObject({
      message: expect.stringContaining("bad options") as string,
    });
  });

  it("keeps the failure message it reported", async () => {
    const world = new FakeWorld();
    const start = world.runtime.start();
    await world.launch();
    world.processes[0]?.exit(3);
    const failed = await start;
    world.connections[0]?.lose("the connection was closed");
    world.connections[0]?.initialized.reject(new Error("connection got disposed"));
    await world.flush();
    expect(world.runtime.state).toEqual(failed);
  });

  it("announces when a stuck process is finally gone", async () => {
    const world = new FakeWorld();
    const reasons: unknown[] = [];
    world.runtime.onDidChangeState((state) => {
      reasons.push(state.status === "failed" ? state.reason : state.status);
    });
    void world.runtime.start();
    await world.launch();
    for (let i = 0; i < 3; i++) {
      world.timer?.fire(); // Start, terminate and kill.
    }
    world.processes[0]?.exit();
    expect(reasons).toEqual(["starting", "stopping", "stuck", "start-timeout"]);
  });

  it("aborts the session signal before the next server starts", async () => {
    const world = new FakeWorld();
    void world.runtime.start();
    await world.becomeReady();
    const signal = world.connections[0]?.signal;
    expect(signal?.aborted).toBe(false);
    void world.runtime.restart();
    expect(signal?.aborted).toBe(true);
    expect(world.launches).toHaveLength(1);
  });

  it.for(["SIGSEGV", "SIGKILL"] as const)("logs that %s caused a restart", async (signal) => {
    const world = new FakeWorld();
    const warnings: string[] = [];
    world.log = {
      ...silentLog,
      warn: (message) => {
        warnings.push(message);
      },
    };
    void world.runtime.start();
    await world.becomeReady();
    world.connections[0]?.lose("the connection was closed");
    world.processes[0]?.exit(null, signal);
    await world.becomeReady();
    void world.runtime.restart();
    await world.cooperate();
    expect(world.processes).toHaveLength(3);
    expect(warnings).toEqual([
      `Restarting the language server: the connection was closed; was ended by ${signal}`,
    ]);
  });

  it("reports a process that survives being killed, and starts once it is gone", async () => {
    const world = new FakeWorld();
    void world.runtime.start();
    await world.becomeReady();
    const restart = world.runtime.restart();
    world.timer?.fire();
    world.timer?.fire();
    world.timer?.fire();
    expect(await restart).toMatchObject({ status: "failed", reason: "stuck" });
    expect(world.processes).toHaveLength(1);

    world.processes[0]?.exit();
    await world.becomeReady();
    expect(world.runtime.state).toEqual({ status: "running" });
  });

  it("stops within the five seconds VS Code allows for deactivation", async () => {
    const world = new FakeWorld();
    void world.runtime.start();
    await world.becomeReady();
    const disposal = world.runtime.dispose();
    let total = 0;
    while (world.timer !== undefined) {
      total += world.timer.ms;
      world.timer.fire();
    }
    await disposal;
    expect(total).toBeLessThanOrEqual(4_000);
    expect(world.processes[0]?.signals).toEqual(["terminate", "kill"]);
  });

  it("keeps working when listeners, the log and the settings throw", async () => {
    const world = new FakeWorld();
    world.log = { trace: fail, debug: fail, info: fail, warn: fail, error: fail };
    world.startTimeoutSeconds = fail;
    world.runtime.onDidChangeState(fail);
    world.runtime.onDidStart(() => Promise.reject(new Error("async")));
    void world.runtime.start();
    expect(world.timer?.ms).toBe(30_000);
    await world.becomeReady();
    expect(world.runtime.state).toEqual({ status: "running" });
    const stop = world.runtime.stop();
    await world.cooperate();
    expect(await stop).toEqual({ status: "stopped" });
  });

  it("accepts requests from inside a listener", async () => {
    const world = new FakeWorld();
    world.runtime.onDidStart(() => world.runtime.stop());
    void world.runtime.start();
    await world.becomeReady();
    await world.cooperate();
    expect(world.runtime.state).toEqual({ status: "stopped" });
    expect(world.alive).toEqual([]);
  });
});

describe("startTimeoutMs", () => {
  it.each([
    [5, 5_000],
    [0, 30_000],
    [-1, 30_000],
    [Number.NaN, 30_000],
    ["10", 30_000],
    [undefined, 30_000],
    [Number.POSITIVE_INFINITY, 600_000],
    [100_000, 600_000],
  ])("%s seconds becomes %d ms", (seconds, ms) => {
    expect(startTimeoutMs(seconds)).toBe(ms);
  });
});
