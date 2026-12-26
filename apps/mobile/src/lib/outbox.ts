import type { DraftStore, OwnDrafts } from "./drafts";

/**
 * Chat messages and comments that have left the field and not yet reached the server. They show in the conversation
 * at once, leave one at a time per conversation so they arrive in the order written, and stay (with the draft store,
 * across restarts) until they are sent or the person deletes them. An item's `id` is the key it is sent with, so the
 * server takes a retry for the same message. Pure: the store and the call are passed in.
 */

export type Queued = { id: string; createdAt: number; failed?: boolean };
export type Outgoing = Queued & { roomId: string; parentId?: string; nodes: unknown[]; text: string };

export const outboxKey = (roomId: string, parentId?: string) => `outbox:${roomId}:${parentId ?? ""}`;

type Send<T> = (item: T) => Promise<unknown>;

export function createOutbox<T extends Queued>(
  store: Pick<DraftStore, "own" | "flush">,
  keyOf: (item: T) => string,
  /** After a failed send; true when the item was given back to the person and leaves the outbox. */
  returned: (own: OwnDrafts, item: T, error: Error) => boolean = () => false,
) {
  const flights = new Set<string>();
  const queues = new Map<string, Promise<void>>();
  const change = (own: OwnDrafts, item: T, next: (current: T) => T | null) =>
    own.set<T[]>(keyOf(item), (list = []) => {
      const after = list.flatMap((o) => (o.id === item.id ? (next(o) ?? []) : o));
      return after.length ? after : undefined;
    });

  function dispatch(own: OwnDrafts, item: T, send: Send<T>) {
    const key = keyOf(item);
    const waiting = () => !!own.get<T[]>(key)?.some((o) => o.id === item.id);
    flights.add(item.id);
    store.flush();
    const next = (queues.get(key) ?? Promise.resolve()).then(async () => {
      // Deleted while it waited its turn.
      if (!waiting()) return void flights.delete(item.id);
      try {
        await send(item);
        flights.delete(item.id);
        change(own, item, () => null);
      } catch (error) {
        flights.delete(item.id);
        const back = waiting() && returned(own, item, error as Error);
        change(own, item, (o) => (back ? null : { ...o, failed: true }));
      }
    });
    queues.set(key, next);
    return next;
  }

  return {
    add(item: T, send: Send<T>) {
      const own = store.own();
      own.set<T[]>(keyOf(item), (list = []) => [...list, item]);
      return dispatch(own, item, send);
    },
    retry(item: T, send: Send<T>) {
      if (flights.has(item.id)) return Promise.resolve();
      const own = store.own();
      change(own, item, ({ failed: _, ...o }) => o as T);
      return dispatch(own, item, send);
    },
    discard: (item: T) => change(store.own(), item, () => null),
    /** False for one that was in the air when the app closed: nothing is sending it now. */
    sending: (item: T) => !item.failed && flights.has(item.id),
  };
}
