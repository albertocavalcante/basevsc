import { describe, expect, it } from "vitest";
import { type LifecycleEvent, type Phase, step } from "../src/server/lifecycle.ts";
import { bugs } from "./bugs.ts";
import { explore } from "./explore.ts";

const phases = {
  stopped: true,
  starting: true,
  running: true,
  "shutting-down": true,
  terminating: true,
  killing: true,
  failed: true,
  stuck: true,
} satisfies Record<Phase, true>;
const events = {
  start: true,
  stop: true,
  restart: true,
  dispose: true,
  ready: true,
  broken: true,
  exited: true,
} satisfies Record<Exclude<LifecycleEvent["type"], "deadline">, true>;

describe("every reachable lifecycle state", () => {
  const verdict = explore(step);

  it("keeps the rules", () => {
    expect(verdict.trace).toEqual([]);
    expect(verdict.violation).toBeUndefined();
  });

  it("is explored: every event is tried in every phase", () => {
    const missing = Object.keys(phases).flatMap((phase) =>
      Object.keys(events)
        .map((event) => `${phase}/${event}`)
        .filter((pair) => !verdict.covered.has(pair))
    );
    expect(missing).toEqual([]);
    // Guards against an exploration that quietly stops early.
    expect(verdict.states).toBeGreaterThan(200);
  });
});

describe("planted bugs", () => {
  it.each(Object.entries(bugs))("catches: %s", (_name, bug) => {
    expect(explore(bug.step).violation).toContain(bug.violation);
  });
});
