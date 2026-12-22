import { type Effect, type Step, step } from "../src/server/lifecycle.ts";

/** The correct lifecycle with some effects missing. */
const without =
  (drop: (effect: Effect) => boolean): Step =>
  (s, e) => {
    const [next, effects] = step(s, e);
    return [next, effects.filter((effect) => !drop(effect))];
  };

export interface Bug {
  readonly step: Step;
  /** Part of what the exploration must report, so a bug is not caught by accident. */
  readonly violation: string;
}

/** Mistakes made in real extensions, or easy to make when editing the lifecycle. */
export const bugs: Readonly<Record<string, Bug>> = {
  "no start deadline": {
    step: without((x) => x.type === "arm" && x.timer === "start"),
    violation: 'stuck in "starting", server hung',
  },
  "no shutdown deadline": {
    step: without((x) => x.type === "arm" && x.timer === "shutdown"),
    violation: 'stuck in "shutting-down", server hung',
  },
  "never escalates to kill": {
    step: (s, e) => (e.type === "deadline" && e.timer === "terminate" ? [s, []] : step(s, e)),
    violation: 'stuck in "terminating", server hung',
  },
  "waits forever for a killed server": {
    step: without((x) => x.type === "arm" && x.timer === "kill"),
    violation: 'stuck in "killing", server unkillable',
  },
  "kills without asking first": {
    step: (s, e) => {
      const [next, effects] = step(s, e);
      return [
        next,
        effects.map((x) => (x.type === "terminate" ? { type: "kill", gen: x.gen } : x)),
      ];
    },
    violation: "killed without a chance to exit",
  },
  "restart does not wait for the old server": {
    step: (s, e) =>
      e.type === "restart" && s.phase === "running"
        ? step({ ...s, phase: "stopped" }, e)
        : step(s, e),
    violation: "two servers alive at once",
  },
  "restart is ignored while starting": {
    step: (s, e) => (e.type === "restart" && s.phase === "starting" ? [s, []] : step(s, e)),
    violation: "the restarted server is the old one",
  },
  "restart is forgotten while stopping": {
    step: (s, e) => (e.type === "restart" && s.phase === "shutting-down" ? [s, []] : step(s, e)),
    violation: "asked to run but ended stopped",
  },
  "stop is forgotten while a restart is pending": {
    step: (s, e) => (e.type === "stop" && s.phase === "terminating" ? [s, []] : step(s, e)),
    violation: "asked to stop but ended running",
  },
  "starts again after disposal": {
    step: (s, e) =>
      step(e.type === "start" && s.want === "dispose" ? { ...s, want: "stop" } : s, e),
    violation: "spawned after dispose",
  },
  "events are not tied to a server": {
    step: (s, e) => step(s, "gen" in e ? { ...e, gen: s.gen } : e),
    violation: "asked to run but ended failed",
  },
  "stopping counts as a crash": {
    step: (s, e) =>
      e.type === "exited" && e.gen === s.gen && s.phase === "shutting-down"
        ? step({ ...s, phase: "running", want: "run" }, e)
        : step(s, e),
    violation: "asked to stop but ended running",
  },
  "crash restarts are not counted": {
    step: (s, e) => {
      const [next, effects] = step(s, e);
      return [{ ...next, crashes: Math.min(next.crashes, 1) }, effects];
    },
    violation: "should have failed with crash-limit",
  },
  "a broken connection counts as an exit": {
    step: (s, e) =>
      e.type === "broken" && s.phase === "running"
        ? step(s, { type: "exited", gen: e.gen })
        : step(s, e),
    violation: "two servers alive at once",
  },
  "timer left behind": {
    step: without((x) => x.type === "disarm"),
    violation: "a timer is still armed when",
  },
  "failure without a reason": {
    step: (s, e) => {
      const [next, effects] = step(s, e);
      return [next.phase === "failed" ? { ...next, failure: undefined } : next, effects];
    },
    violation: "should have failed with start-timeout",
  },
  "never asks the server to shut down": {
    step: without((x) => x.type === "shutdown"),
    violation: "a working server was not asked to shut down",
  },
  "waits for a broken connection to shut down": {
    step: (s, e) => (e.type === "broken" && s.phase === "shutting-down" ? [s, []] : step(s, e)),
    violation: "waits for an answer on a broken connection",
  },
  "never restarts after a crash": {
    step: (s, e) =>
      e.type === "exited" && s.phase === "running" ? step({ ...s, crashes: 4 }, e) : step(s, e),
    violation: "asked to run but ended failed",
  },
  "retries a server that never worked": {
    step: (s, e) =>
      e.type === "exited" && s.phase === "starting" && s.crashes === 0 && e.gen === s.gen
        ? step({ ...s, phase: "running" }, e)
        : step(s, e),
    violation: "should have failed with start-failed",
  },
  "a stable server keeps its old crashes": {
    step: (s, e) => (e.type === "deadline" && e.timer === "stable" ? [s, []] : step(s, e)),
    violation: "asked to run but ended failed",
  },
  "a user restart keeps the old crashes": {
    step: (s, e) => {
      const [next, effects] = step(s, e);
      return [e.type === "restart" ? { ...next, crashes: s.crashes } : next, effects];
    },
    violation: "should have failed with start-failed",
  },
  "wrong failure reason": {
    step: (s, e) => {
      const [next, effects] = step(s, e);
      const wrong = next.failure === "start-timeout";
      return [wrong ? { ...next, failure: "start-failed" } : next, effects];
    },
    violation: "should have failed with start-timeout",
  },
  "gives up on a stuck server that finally exits": {
    step: (s, e) =>
      e.type === "exited" && s.phase === "stuck" ? step({ ...s, want: "stop" }, e) : step(s, e),
    violation: "asked to run but ended stopped",
  },
};
