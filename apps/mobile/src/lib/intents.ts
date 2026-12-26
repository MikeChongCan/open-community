/**
 * One intent per thing a person can flip (a like, a follow, a vote, an RSVP): the value the server last confirmed
 * and the value they want now. The screen changes on press; the server is told one change at a time until the two
 * agree, so tapping twice in a row never leaves them apart. If a call fails, the screen goes back to the confirmed
 * value. Pure: the cache and the network are passed in.
 */

export type Intent<T> = {
  key: string;
  /** What the screen shows now (used only when nothing is in flight for this key). */
  from: T;
  to: T;
  apply: (value: T) => void | Promise<void>;
  send: (value: T) => Promise<unknown>;
  /** What the server made of it, from its answer, where that can be another value than the one asked for. */
  outcome?: (answer: unknown) => T;
  failed: (error: Error) => void;
};

export function createIntents() {
  const open = new Map<string, { confirmed: unknown; wanted: unknown }>();
  return {
    /** Resolves true for the call that drove the key to rest (refresh then); false when it only changed the wish. */
    async set<T>({ key, from, to, apply, send, outcome, failed }: Intent<T>): Promise<boolean> {
      const running = open.get(key);
      if (running) {
        running.wanted = to;
        await apply(to);
        return false;
      }
      const entry = { confirmed: from as unknown, wanted: to as unknown };
      open.set(key, entry);
      try {
        await apply(to);
        while (!Object.is(entry.wanted, entry.confirmed)) {
          const target = entry.wanted as T;
          const answer = await send(target);
          entry.confirmed = outcome ? outcome(answer) : target;
          if (Object.is(entry.wanted, target) && !Object.is(entry.confirmed, target)) await apply((entry.wanted = entry.confirmed) as T);
        }
      } catch (error) {
        entry.wanted = entry.confirmed;
        await apply(entry.confirmed as T);
        failed(error as Error);
      } finally {
        open.delete(key);
      }
      return true;
    },
  };
}
