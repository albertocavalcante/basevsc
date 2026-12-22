import { describeError, type Log } from "./log.ts";

export interface Disposable {
  readonly dispose: () => void;
}

export type Listener<T> = (value: T) => unknown;

export class Listeners<T> {
  private readonly entries = new Set<{ readonly listener: Listener<T> }>();

  add(listener: Listener<T>): Disposable {
    const entry = { listener };
    this.entries.add(entry);
    return {
      dispose: () => {
        this.entries.delete(entry);
      },
    };
  }

  /** A listener's failure is its own: it is logged and nothing else changes. */
  notify(value: T, log: Log): void {
    const failed = (error: unknown): void => {
      log.error(`Language server listener failed: ${describeError(error)}`);
    };
    // Copied first: a listener added meanwhile waits for the next value.
    // oxlint-disable-next-line unicorn/no-useless-spread
    for (const { listener } of [...this.entries]) {
      try {
        Promise.resolve(listener(value)).catch(failed);
      } catch (error) {
        failed(error);
      }
    }
  }
}
