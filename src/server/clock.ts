/** Runs `callback` once after `ms`; the returned function cancels it. */
export type Clock = (ms: number, callback: () => void) => () => void;

export const systemClock: Clock = (ms, callback) => {
  const timer = setTimeout(callback, ms);
  return () => {
    clearTimeout(timer);
  };
};
