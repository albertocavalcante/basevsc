/**
 * The server lifecycle as a pure function: state + event -> state + effects.
 *
 * No processes, timers, promises or `vscode` here. The runtime performs the
 * returned effects and reports what happened as new events, so every reachable
 * state can be checked exhaustively (see test/lifecycle.test.ts).
 */

export type Phase =
  | "stopped"
  | "starting"
  | "running"
  /** Asked to shut down over the protocol. */
  | "shutting-down"
  /** Asked to exit with a signal it can handle. */
  | "terminating"
  /** Killed outright; waiting for the operating system to report the exit. */
  | "killing"
  | "failed"
  /** Still alive after being killed. What was wanted happens if it ever goes. */
  | "stuck";

/** What should be true once the current process is gone. */
export type Want = "run" | "stop" | "dispose";

export type FailureReason = "start-timeout" | "start-failed" | "crash-limit";

export interface State {
  readonly phase: Phase;
  readonly want: Want;
  /** Identifies one server process. Events from older ones are ignored. */
  readonly gen: number;
  /** Automatic restarts since the last user request or stable period. */
  readonly crashes: number;
  /** Why the lifecycle gave up; ends in "failed" once the process is gone. */
  readonly failure: FailureReason | undefined;
}

/** At most one timer is armed at a time. Its name keeps a late one from being misread. */
export type Timer = "start" | "stable" | "shutdown" | "terminate" | "kill";

export interface UserEvent {
  readonly type: "start" | "stop" | "restart" | "dispose";
}
export type ServerEvent =
  /** The server answered `initialize`. */
  | { readonly type: "ready"; readonly gen: number }
  /** The connection is unusable, but the process may still be alive. */
  | { readonly type: "broken"; readonly gen: number }
  /** The process is gone, or was never created. */
  | { readonly type: "exited"; readonly gen: number }
  | { readonly type: "deadline"; readonly gen: number; readonly timer: Timer };
export type LifecycleEvent = UserEvent | ServerEvent;

export type Effect =
  | { readonly type: "spawn" | "shutdown" | "terminate" | "kill"; readonly gen: number }
  /** Replaces any armed timer. */
  | { readonly type: "arm"; readonly gen: number; readonly timer: Timer }
  | { readonly type: "disarm" };

export type Transition = readonly [State, readonly Effect[]];
export type Step = (state: State, event: LifecycleEvent) => Transition;

/** Same budget as vscode-languageclient's default error handler. */
export const MAX_AUTOMATIC_RESTARTS = 4;

export const initialState: State = {
  phase: "stopped",
  want: "stop",
  gen: 0,
  crashes: 0,
  failure: undefined,
};

function spawn(s: State): Transition {
  const gen = s.gen + 1;
  return [
    { ...s, phase: "starting", want: "run", gen, failure: undefined },
    [
      { type: "spawn", gen },
      { type: "arm", gen, timer: "start" },
    ],
  ];
}

const endingPhase = {
  shutdown: "shutting-down",
  terminate: "terminating",
  kill: "killing",
} as const;

/** Tries one way of ending the process, with a limit on how long to wait for it. */
function endBy(s: State, how: keyof typeof endingPhase): Transition {
  const { gen } = s;
  return [
    { ...s, phase: endingPhase[how] },
    [
      { type: how, gen },
      { type: "arm", gen, timer: how },
    ],
  ];
}

/** The process is gone: do what was wanted. */
function settle(s: State): Transition {
  if (s.want === "run") {
    return spawn(s);
  }
  return [{ ...s, phase: s.failure === undefined ? "stopped" : "failed" }, [{ type: "disarm" }]];
}

/** The server stopped working without being asked to. */
function crashed(s: State, gone: boolean): Transition {
  let next: State;
  if (s.phase === "starting" && s.crashes === 0) {
    // It never worked, so trying again by ourselves would most likely fail too.
    next = { ...s, want: "stop", failure: "start-failed" };
  } else if (s.crashes >= MAX_AUTOMATIC_RESTARTS) {
    next = { ...s, want: "stop", failure: "crash-limit" };
  } else {
    next = { ...s, crashes: s.crashes + 1 };
  }
  return gone ? settle(next) : endBy(next, "terminate");
}

/** `start` and `restart` differ only in what they do to a server that is up or coming up. */
function run(s: State, request: "start" | "restart"): Transition {
  const next: State = { ...s, want: "run", crashes: 0, failure: undefined };
  switch (s.phase) {
    case "stopped":
    case "failed":
      return spawn(next);
    case "stuck":
      return endBy(next, "kill");
    case "starting":
      // vscode-languageclient cannot shut down a client that is still starting.
      return request === "restart" ? endBy(next, "terminate") : [s, []];
    case "running":
      return request === "restart" ? endBy(next, "shutdown") : [s, []];
    case "shutting-down":
    case "terminating":
    case "killing":
      return [next, []];
  }
}

function end(s: State, want: "stop" | "dispose"): Transition {
  const next: State = { ...s, want, crashes: 0, failure: undefined };
  switch (s.phase) {
    case "stopped":
    case "failed":
      return [{ ...next, phase: "stopped" }, []];
    case "stuck":
      return endBy(next, "kill");
    case "starting":
      return endBy(next, "terminate");
    case "running":
      return endBy(next, "shutdown");
    case "shutting-down":
    case "terminating":
    case "killing":
      return [next, []];
  }
}

function onBroken(s: State): Transition {
  switch (s.phase) {
    case "starting":
    case "running":
      return crashed(s, false);
    case "shutting-down":
      return endBy(s, "terminate"); // It cannot answer any more, so do not wait for it.
    case "stopped":
    case "terminating":
    case "killing":
    case "failed":
    case "stuck":
      return [s, []];
  }
}

function onExited(s: State): Transition {
  switch (s.phase) {
    case "starting":
    case "running":
      return crashed(s, true);
    case "shutting-down":
    case "terminating":
    case "killing":
    case "stuck":
      return settle(s);
    case "stopped":
    case "failed":
      return [s, []];
  }
}

function onDeadline(s: State, timer: Timer): Transition {
  switch (timer) {
    case "start":
      return s.phase === "starting"
        ? endBy({ ...s, want: "stop", failure: "start-timeout" }, "terminate")
        : [s, []];
    case "stable":
      return s.phase === "running" ? [{ ...s, crashes: 0 }, []] : [s, []];
    case "shutdown":
      return s.phase === "shutting-down" ? endBy(s, "terminate") : [s, []];
    case "terminate":
      return s.phase === "terminating" ? endBy(s, "kill") : [s, []];
    case "kill":
      return s.phase === "killing" ? [{ ...s, phase: "stuck" }, []] : [s, []];
  }
}

export const step: Step = (s, event) => {
  // Disposal is final, and events from older processes no longer matter.
  const ignored = "gen" in event ? event.gen !== s.gen : s.want === "dispose";
  if (ignored) {
    return [s, []];
  }
  switch (event.type) {
    case "start":
    case "restart":
      return run(s, event.type);
    case "stop":
    case "dispose":
      return end(s, event.type);
    case "ready":
      return s.phase === "starting"
        ? [{ ...s, phase: "running" }, [{ type: "arm", gen: s.gen, timer: "stable" }]]
        : [s, []];
    case "broken":
      return onBroken(s);
    case "exited":
      return onExited(s);
    case "deadline":
      return onDeadline(s, event.timer);
  }
};

/** Nothing further happens without a user request or the server itself. */
export function isSettled(phase: Phase): boolean {
  return phase === "stopped" || phase === "running" || phase === "failed" || phase === "stuck";
}
