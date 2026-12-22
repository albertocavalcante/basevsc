/** The part of VS Code's `LogOutputChannel` used here. */
export interface Log {
  readonly trace: (message: string) => void;
  readonly debug: (message: string) => void;
  readonly info: (message: string) => void;
  readonly warn: (message: string) => void;
  readonly error: (message: string) => void;
}

/**
 * VS Code closes an extension's log channel while the server is still
 * stopping, and writing to a closed channel throws. The result ignores that;
 * nowhere is left to report it.
 */
export function tolerantLog<T extends Log>(log: T): T {
  // An empty target, because a proxy may not wrap the methods of a frozen one.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `get` answers for it.
  return new Proxy({} as T, {
    get: (_target, name): unknown => {
      const member: unknown = Reflect.get(log, name);
      if (typeof member !== "function") {
        return member;
      }
      return (...args: unknown[]): unknown => {
        try {
          return Reflect.apply(member, log, args);
        } catch {
          return undefined;
        }
      };
    },
  });
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
