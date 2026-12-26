/**
 * What a person has written and not yet sent: comment, chat message, post, introduction. Kept outside the screens so
 * that leaving one, changing space or a failed send loses nothing, and written to the device so a restart does not
 * either. A person is another member (actor) in each of their communities, and each member has their own drafts:
 * switching community and back finds them again. Another account on this device starts with none.
 * Pure: where it is written is passed in.
 */

export type DraftStorage = {
  read: () => string | null;
  write: (text: string) => void;
  /** Write now what `write` may still be holding back. */
  flush?: () => void;
};

type Next<T> = T | undefined | ((current: T | undefined) => T | undefined);

/** The drafts of the member who was active when it was taken. */
export type OwnDrafts = {
  get: <T>(key: string) => T | undefined;
  set: <T>(key: string, next: Next<T>) => void;
};

type Drafts = Record<string, unknown>;
type Saved = { user: string | null; actors: Record<string, Drafts> };

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

const parse = (text: string | null): Saved => {
  try {
    const value = JSON.parse(text ?? "") as { user?: string; actors?: unknown; owner?: string; drafts?: unknown };
    if (isRecord(value.actors)) return { user: value.user ?? null, actors: value.actors as Saved["actors"] };
    // Until December 2026 the file held one member's drafts.
    if (isRecord(value.drafts) && value.owner) return { user: null, actors: { [value.owner]: value.drafts } };
  } catch {
    // Nothing saved yet, or a half-written file.
  }
  return { user: null, actors: {} };
};

export function createDraftStore(storage: DraftStorage) {
  let saved: Saved | null = null;
  let actor: string | null = null;
  /** Counts the accounts the drafts were thrown away with: work begun for one of them writes nothing after. */
  let account = 0;
  const listeners = new Set<() => void>();
  const state = () => (saved ??= parse(storage.read()));
  const changed = () => listeners.forEach((l) => l());
  const commit = (next: Saved) => {
    saved = next;
    storage.write(JSON.stringify(next));
  };
  const read = <T>(of: string | null, key: string) => (of ? (state().actors[of]?.[key] as T | undefined) : undefined);
  const write = <T>(of: string | null, key: string, next: Next<T>) => {
    if (!of) return;
    const current = read<T>(of, key);
    const value = typeof next === "function" ? (next as (c: T | undefined) => T | undefined)(current) : next;
    if (value === current) return;
    const { user, actors } = state();
    const drafts = { ...actors[of] };
    if (value === undefined) delete drafts[key];
    else drafts[key] = value;
    commit({ user, actors: { ...actors, [of]: drafts } });
    changed();
  };
  return {
    /** Whose drafts are open: null until the member is known. Nothing is read or kept while it is null. */
    actor: () => actor,
    get: <T>(key: string) => read<T>(actor, key),
    keys: () => Object.keys((actor && state().actors[actor]) || {}),
    /** `undefined` removes the draft. A function gets what is there now (a send finishing while the person types). */
    set: <T>(key: string, next: Next<T>) => write(actor, key, next),
    /**
     * The open member's drafts, for work that may end after they switched community: it still lands with them. Once
     * they signed out or another account signed in, it writes nothing.
     */
    own(): OwnDrafts {
      const of = actor;
      const since = account;
      return { get: (key) => read(of, key), set: (key, next) => void (since === account && write(of, key, next)) };
    },
    /**
     * Show this member's drafts. A new account (`userId`) starts empty; null when only the member is known (offline).
     * Without a member (signing in, switching community) none are shown and all are kept.
     */
    open(userId: string | null, actorId: string | null) {
      const { user, actors } = state();
      if (userId && actorId && userId !== user) {
        const mine = user === null ? actors[actorId] : undefined;
        if (user !== null) account++;
        commit({ user: userId, actors: mine ? { [actorId]: mine } : {} });
      } else if (actorId === actor) return;
      actor = actorId;
      changed();
    },
    clear() {
      actor = null;
      account++;
      commit({ user: null, actors: {} });
      storage.flush?.();
      changed();
    },
    /** Before a send: a retry after the app was killed must find what was sent, and with which key. */
    flush: () => storage.flush?.(),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type DraftStore = ReturnType<typeof createDraftStore>;
