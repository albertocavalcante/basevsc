/**
 * Explores every reachable state of a lifecycle `Step` against a hostile
 * environment: the server may answer, hang, break or die at any moment, a kill
 * may not work, and the user may ask for anything at any time.
 *
 * What the user asked for is tracked here, separately from `State`, so that a
 * lifecycle that forgets a request is caught rather than believed.
 */
import {
  type Effect,
  type FailureReason,
  initialState,
  isSettled,
  type LifecycleEvent,
  MAX_AUTOMATIC_RESTARTS,
  type State,
  type Step,
  type Timer,
} from "../src/server/lifecycle.ts";

interface World {
  readonly s: State;
  /** Processes that really exist, whatever the lifecycle believes. */
  readonly live: readonly { readonly gen: number; readonly signal: "none" | "term" | "kill" }[];
  readonly timer: { readonly gen: number; readonly timer: Timer } | undefined;
  readonly asked: "run" | "stop" | "dispose";
  /** Set when giving up is right, and why. Anything else must end as asked. */
  readonly excuse: FailureReason | undefined;
  /** The server a restart asked to replace. */
  readonly replaced: number | undefined;
  /** A request still waits for its spawn. */
  readonly due: boolean;
  /** Spawns that no user asked for, since the last request or stable period. */
  readonly automatic: number;
  /** A rule that this step itself broke. */
  readonly broke: string | undefined;
}

type ServerKind = "good" | "hung" | "unkillable";

export interface Verdict {
  readonly states: number;
  readonly transitions: number;
  /** Every `phase/event` pair that was tried. */
  readonly covered: ReadonlySet<string>;
  readonly violation: string | undefined;
  /** The shortest sequence of events that leads to the violation. */
  readonly trace: readonly string[];
}

const start: World = {
  s: initialState,
  live: [],
  timer: undefined,
  asked: "stop",
  excuse: undefined,
  replaced: undefined,
  due: false,
  automatic: 0,
  broke: undefined,
};

/** Why the lifecycle may give up when the server fails now, if it may. */
function excuseFor(w: World, gen: number): FailureReason | undefined {
  const { phase } = w.s;
  if (gen !== w.s.gen || (phase !== "starting" && phase !== "running")) {
    return w.excuse;
  }
  if (phase === "starting" && w.automatic === 0) {
    return "start-failed";
  }
  return w.automatic >= MAX_AUTOMATIC_RESTARTS ? "crash-limit" : w.excuse;
}

/** Records what an event means for the outside world, before the lifecycle sees it. */
function track(w: World, e: LifecycleEvent): World {
  switch (e.type) {
    case "start":
    case "restart":
    case "stop":
    case "dispose": {
      if (w.asked === "dispose") {
        return w;
      }
      const wantsServer = e.type === "start" || e.type === "restart";
      const up = w.s.phase === "starting" || w.s.phase === "running";
      return {
        ...w,
        asked: wantsServer ? "run" : e.type,
        excuse: undefined,
        replaced: e.type === "restart" ? w.s.gen : w.replaced,
        due: wantsServer && (e.type === "restart" || !up),
      };
    }
    case "exited":
      return {
        ...w,
        live: w.live.filter((p) => p.gen !== e.gen),
        excuse: excuseFor(w, e.gen),
      };
    case "broken":
      return { ...w, excuse: excuseFor(w, e.gen) };
    case "deadline":
      return {
        ...w,
        timer: undefined,
        excuse: e.timer === "start" ? "start-timeout" : w.excuse,
        automatic: e.timer === "stable" ? 0 : w.automatic,
      };
    case "ready":
      return w;
  }
}

function perform(w: World, effect: Effect): World {
  switch (effect.type) {
    case "spawn": {
      let { broke } = w;
      if (w.live.length > 0) {
        broke = "two servers alive at once";
      } else if (w.asked !== "run") {
        broke = `spawned after ${w.asked}`;
      }
      return {
        ...w,
        live: [...w.live, { gen: effect.gen, signal: "none" }],
        due: false,
        automatic: w.due ? 0 : w.automatic + 1,
        broke,
      };
    }
    case "shutdown":
      return w;
    case "terminate":
    case "kill": {
      const signal = effect.type === "kill" ? "kill" : "term";
      const target = w.live.find((p) => p.gen === effect.gen);
      const rude = signal === "kill" && target?.signal === "none";
      return {
        ...w,
        live: w.live.map((p) => (p.gen === effect.gen ? { ...p, signal } : p)),
        broke: rude ? "killed without a chance to exit" : w.broke,
      };
    }
    case "arm":
      return { ...w, timer: { gen: effect.gen, timer: effect.timer } };
    case "disarm":
      return { ...w, timer: undefined };
  }
}

/** Rules about a single step. */
function misstep(
  w: World,
  e: LifecycleEvent,
  s: State,
  effects: readonly Effect[]
): string | undefined {
  const current = "gen" in e && e.gen === w.s.gen;
  if (
    w.s.phase === "running" &&
    (e.type === "stop" || e.type === "restart" || e.type === "dispose") &&
    !effects.some((effect) => effect.type === "shutdown")
  ) {
    return "a working server was not asked to shut down";
  }
  if (current && e.type === "broken" && s.phase === "shutting-down") {
    return "waits for an answer on a broken connection";
  }
  return undefined;
}

function apply(w: World, e: LifecycleEvent, step: Step): World {
  const [s, effects] = step(w.s, e);
  const after = effects.reduce<World>((world, effect) => perform(world, effect), {
    ...track(w, e),
    s,
  });
  return { ...after, broke: after.broke ?? misstep(w, e, s, effects) };
}

const requests: readonly LifecycleEvent[] = [
  { type: "start" },
  { type: "stop" },
  { type: "restart" },
  { type: "dispose" },
];
const timers: readonly Timer[] = ["start", "stable", "shutdown", "terminate", "kill"];

/** Everything that could happen next, late and duplicate messages included. */
function possible(w: World): LifecycleEvent[] {
  const { gen } = w.s;
  const events: LifecycleEvent[] = [...requests];
  if (w.timer !== undefined) {
    events.push({ type: "deadline", ...w.timer });
  }
  const senders = new Set([...w.live.map((p) => p.gen), gen, gen - 1]);
  for (const sender of senders) {
    if (sender > 0) {
      events.push(
        { type: "ready", gen: sender },
        { type: "broken", gen: sender },
        { type: "exited", gen: sender }
      );
    }
  }
  return events.filter((e) => !isImpossible(w, e));
}

/** A process that is still alive has not exited, and one that is gone cannot become ready. */
function isImpossible(w: World, e: LifecycleEvent): boolean {
  const { phase, gen } = w.s;
  const up = phase === "starting" || phase === "running";
  return "gen" in e && e.gen === gen && up && !w.live.some((p) => p.gen === gen);
}

/** Generations only matter relative to the current one, which keeps the space finite. */
function key(w: World): string {
  const { gen, ...rest } = w.s;
  return JSON.stringify([
    rest,
    Math.min(gen, 2),
    w.live.map((p) => [p.gen - gen, p.signal]),
    w.timer && [w.timer.gen - gen, w.timer.timer],
    w.asked,
    w.excuse,
    w.replaced === gen,
    w.due,
    w.automatic,
  ]);
}

/** What happens next if the user does nothing and the server behaves as described. */
function next(w: World, server: ServerKind): LifecycleEvent | undefined {
  const [p] = w.live;
  const { phase } = w.s;
  if (server === "good" && p !== undefined) {
    if (phase === "starting") {
      return { type: "ready", gen: p.gen };
    }
    if (phase === "shutting-down" || p.signal !== "none") {
      return { type: "exited", gen: p.gen };
    }
  }
  if (server === "hung" && p?.signal === "kill") {
    return { type: "exited", gen: p.gen };
  }
  return w.timer && { type: "deadline", ...w.timer };
}

/** Lets things take their course until nothing is in progress. */
function run(from: World, step: Step, server: ServerKind): World | string {
  let w = from;
  for (let i = 0; i < 20; i++) {
    if (isSettled(w.s.phase)) {
      return w;
    }
    const e = next(w, server);
    if (e === undefined) {
      return `stuck in "${w.s.phase}", server ${server}`;
    }
    w = apply(w, e, step);
  }
  return `never settles, server ${server}`;
}

function safety(w: World): string | undefined {
  const { phase, gen, failure } = w.s;
  const over = phase === "stopped" || phase === "failed";
  if (w.broke !== undefined) {
    return w.broke;
  }
  if (over && w.live.length > 0) {
    return `reported ${phase} but a server is still alive`;
  }
  if ((over || phase === "stuck") && w.timer !== undefined) {
    return `a timer is still armed when ${phase}`;
  }
  if (phase === "running" && !w.live.some((p) => p.gen === gen)) {
    return "reported running without a server";
  }
  if (phase === "running" && w.asked !== "run") {
    return `running after ${w.asked}`;
  }
  if (phase === "running" && w.replaced === gen) {
    return "the restarted server is the old one";
  }
  if (isSettled(phase) && phase !== "stuck" && (phase === "failed") !== (failure !== undefined)) {
    return "a failure without a reason, or a reason without a failure";
  }
  if (w.automatic > MAX_AUTOMATIC_RESTARTS) {
    return "restarts a crashing server without limit";
  }
  return undefined;
}

function progress(w: World, step: Step): string | undefined {
  const good = run(w, step, "good");
  if (typeof good === "string") {
    return good;
  }
  const { phase } = good.s;
  const expected = phase === (w.asked === "run" ? "running" : "stopped");
  const excused = phase === "failed" && w.excuse !== undefined && good.s.failure === w.excuse;
  if (w.excuse !== undefined && w.asked === "run" && !excused && w.s.phase !== "stuck") {
    return `should have failed with ${w.excuse} but ended ${phase}`;
  }
  if (!expected && !excused && w.s.phase !== "stuck") {
    return `asked to ${w.asked} but ended ${phase}`;
  }
  const hung = run(w, step, "hung");
  if (typeof hung === "string") {
    return hung;
  }
  if (w.asked !== "run" && w.s.phase !== "stuck" && hung.live.length > 0) {
    return `a hung server survives ${w.asked}`;
  }
  const unkillable = run(w, step, "unkillable");
  return typeof unkillable === "string" ? unkillable : undefined;
}

/** A timer that fires just as it is replaced must change nothing. */
function lateTimer(w: World, step: Step): string | undefined {
  const late = timers
    .filter((timer) => timer !== w.timer?.timer)
    .find((timer) => {
      const [s, effects] = step(w.s, { type: "deadline", gen: w.s.gen, timer });
      return effects.length > 0 || JSON.stringify(s) !== JSON.stringify(w.s);
    });
  return late && `a late ${late} timer had an effect in "${w.s.phase}"`;
}

function describe(w: World, e: LifecycleEvent): string {
  const timer = e.type === "deadline" ? ` (${e.timer})` : "";
  return e.type + timer + ("gen" in e && e.gen !== w.s.gen ? " (old server)" : "");
}

export function explore(step: Step, limit = 20_000): Verdict {
  const seen = new Set([key(start)]);
  const covered = new Set<string>();
  const queue: { readonly w: World; readonly trace: readonly string[] }[] = [
    { w: start, trace: [] },
  ];
  let transitions = 0;
  const verdict = (violation?: string, trace: readonly string[] = []): Verdict => ({
    states: seen.size,
    transitions,
    covered,
    violation,
    trace,
  });
  for (const { w, trace } of queue) {
    const bad = safety(w) ?? progress(w, step) ?? lateTimer(w, step);
    if (bad !== undefined) {
      return verdict(bad, trace);
    }
    if (seen.size > limit) {
      return verdict("too many states");
    }
    for (const e of possible(w)) {
      transitions++;
      covered.add(`${w.s.phase}/${e.type}`);
      const after = apply(w, e, step);
      const id = key(after);
      if (after.broke !== undefined || !seen.has(id)) {
        seen.add(id);
        queue.push({ w: after, trace: [...trace, describe(w, e)] });
      }
    }
  }
  return verdict();
}
