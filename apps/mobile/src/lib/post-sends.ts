import { isSentAndDeleted, withAttempt, withoutAttempt } from "@terminus/client";
import type { DraftStore } from "./drafts";
import { attemptsOf, type Tried } from "./stored-attempts";

/**
 * The new post being written or published, one per community. That it is on its way belongs to the draft and not to the
 * composer, which can be closed and opened again meanwhile: until the server has answered, the draft can be neither sent
 * again, changed nor deleted. Pure: the store and the call are passed in.
 */

export type PostSend = {
  /** Posts sent from this draft since the app started: a composer whose post is out writes nothing more. */
  sent: number;
  postId: string | null;
  sending: boolean;
  error: Error | null;
};
const IDLE: PostSend = { sent: 0, postId: null, sending: false, error: null };

export function createPostSends<T extends object>(store: Pick<DraftStore, "actor" | "own" | "flush">, newKey: () => string) {
  type Kept = T & Tried;
  const states = new Map<string, PostSend>();
  const listeners = new Map<string, Set<() => void>>();

  /** The draft kept under `key`, for one composer of the member who is active now. */
  return (key: string) => {
    const own = store.own();
    const slot = `${store.actor()} ${key}`;
    const state = () => states.get(slot) ?? IDLE;
    const put = (next: Partial<PostSend>) => {
      states.set(slot, { ...state(), ...next });
      listeners.get(slot)?.forEach((l) => l());
    };
    const { sent } = state();
    let deleted = false;
    const mine = () => !deleted && state().sent === sent && !state().sending;
    return {
      saved: own.get<Kept>(key),
      /** The draft is still on the device (signing out removes it). */
      kept: () => !!own.get(key),
      state,
      /** This composer's post is out. */
      done: () => state().sent !== sent,
      subscribe(listener: () => void) {
        const set = listeners.get(slot) ?? new Set();
        listeners.set(slot, set.add(listener));
        return () => void set.delete(listener);
      },
      /** Whether a composer shows this draft, and so its error. */
      watched: () => !!listeners.get(slot)?.size,
      /** Not once it was posted or deleted: an autosave that ends late must not bring the words back. */
      save(draft: T | undefined) {
        if (!mine()) return;
        own.set<Kept>(key, (current) => {
          const attempts = attemptsOf(current);
          // Words taken out on the way to writing them again keep what was sent; only `discard` forgets it.
          return attempts.length ? ({ ...draft, attempts } as Kept) : (draft as Kept | undefined);
        });
      },
      /** False while the post is on its way: it can no longer be taken back. */
      discard() {
        if (!mine()) return false;
        deleted = true;
        own.set(key, undefined);
        put({ error: null });
        return true;
      },
      /** Resolves with the post, or null when it failed (the draft is kept) or was already on its way. */
      async send<P extends { id: string }>(draft: T, call: (clientKey: string) => Promise<P>): Promise<P | null> {
        if (!mine()) return null;
        const attempts = withAttempt(attemptsOf(own.get<Kept>(key)), draft, newKey);
        const attempt = attempts[attempts.length - 1]!;
        own.set<Kept>(key, { ...draft, attempts, attempt: undefined });
        store.flush();
        put({ sending: true, error: null });
        try {
          const post = await call(attempt.key);
          own.set(key, undefined);
          store.flush();
          put({ sending: false, sent: sent + 1, postId: post.id });
          return post;
        } catch (error) {
          // The post that key made was deleted since: these words are a new post now, the other attempts stand.
          if (isSentAndDeleted(error)) own.set<Kept>(key, (kept) => kept && { ...kept, attempts: withoutAttempt(attemptsOf(kept), attempt.key) });
          put({ sending: false, error: error as Error });
          return null;
        }
      },
    };
  };
}
