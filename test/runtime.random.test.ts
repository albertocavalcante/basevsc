import * as fc from "fast-check";
import { expect, it } from "vitest";
import { FakeWorld } from "./fakes.ts";

type Request = "start" | "stop" | "restart" | "dispose";

/** `n` picks any server ever started, so messages from old ones are included. */
type Action =
  | { readonly do: Request | "timer" | "flush" }
  | {
      readonly do:
        | "launch"
        | "launchFails"
        | "ready"
        | "refuse"
        | "lose"
        | "exit"
        | "shutdownDone"
        | "shutdownFails";
      readonly n: number;
    };

const action: fc.Arbitrary<Action> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ do: fc.constantFrom("start", "stop", "restart") }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("dispose" as const) }) },
  { weight: 5, arbitrary: fc.record({ do: fc.constantFrom("timer", "flush") }) },
  {
    weight: 12,
    arbitrary: fc.record({
      do: fc.constantFrom(
        "launch",
        "launch",
        "ready",
        "ready",
        "launchFails",
        "refuse",
        "lose",
        "exit",
        "shutdownDone",
        "shutdownFails"
      ),
      n: fc.nat({ max: 2 }),
    }),
  }
);

function act(world: FakeWorld, a: Exclude<Action, { readonly do: Request }>): Promise<void> | void {
  if (a.do === "timer") {
    world.timer?.fire();
    return;
  }
  if (a.do === "flush") {
    return world.flush();
  }
  if (!("n" in a)) {
    return;
  }
  // Counting from the newest, which makes the interesting ones likely.
  const launch = world.launches.at(-1 - a.n);
  const process = world.processes.at(-1 - a.n);
  const connection = world.connections.at(-1 - a.n);
  switch (a.do) {
    case "launch":
      launch?.resolve({ command: "server" });
      break;
    case "launchFails":
      launch?.reject(new Error("launch failed"));
      break;
    case "ready":
      if (process?.alive === true) {
        connection?.initialized.resolve();
      }
      break;
    case "refuse":
      connection?.initialized.reject(new Error("refused"));
      break;
    case "lose":
      connection?.lose("lost");
      break;
    case "exit":
      process?.exit();
      break;
    case "shutdownDone":
      connection?.shutdownAnswer?.resolve();
      break;
    case "shutdownFails":
      connection?.shutdownAnswer?.reject(new Error("no"));
      break;
  }
}

function checkRules(world: FakeWorld): void {
  const { state, connection } = world.runtime;
  expect(world.alive.length).toBeLessThanOrEqual(1);
  expect(world.armed).toBeLessThanOrEqual(1);
  if (state.status === "stopped" || (state.status === "failed" && state.reason !== "stuck")) {
    expect(world.alive).toEqual([]);
    expect(world.timer).toBeUndefined();
  }
  if (state.status === "running") {
    expect(world.alive).toEqual([connection?.process]);
    expect(connection?.signal.aborted).toBe(false);
  } else {
    expect(connection).toBeUndefined();
  }
  for (const old of world.connections) {
    if (!world.alive.some((process) => process === old.process)) {
      expect(old.signal.aborted).toBe(true);
    }
  }
}

it("keeps the rules in any order of events", async () => {
  await fc.assert(
    fc.property(fc.array(action, { maxLength: 40 }), async (actions) => {
      const world = new FakeWorld();
      const promises: Promise<unknown>[] = [];
      let disposed = false;
      let statuses = 0;
      let starts = 0;
      world.runtime.onDidChangeState((state) => (statuses += state.status === "running" ? 1 : 0));
      world.runtime.onDidStart(() => (starts += 1));

      for (const a of actions) {
        if (a.do === "start" || a.do === "stop" || a.do === "restart" || a.do === "dispose") {
          disposed ||= a.do === "dispose";
          promises.push(world.runtime[a.do]());
        } else {
          await act(world, a);
        }
        checkRules(world);
      }

      // Whatever happened, a server that behaves from now on ends up as last asked.
      for (const last of ["restart", "stop"] as const) {
        promises.push(world.runtime[last]());
        await world.cooperate();
        checkRules(world);
        const expected = last === "restart" && !disposed ? "running" : "stopped";
        expect(world.runtime.state.status).toBe(expected);
      }
      expect(starts).toBe(statuses);
      expect(world.alive).toEqual([]);
      await Promise.all(promises); // Every request was answered.
    }),
    { numRuns: 3_000 }
  );
});
