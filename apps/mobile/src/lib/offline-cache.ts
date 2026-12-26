import { dehydrate, hydrate, type DehydratedState, type Query, type QueryClient } from "@tanstack/react-query";
import { isGone } from "./screen-state";

/**
 * Bump when a cached shape changes incompatibly, or when the app stops hiding something the server now leaves out: older
 * files are then ignored. 2: a hidden author's name, which version 1 kept and the app itself hid.
 */
export const CACHE_VERSION = 2;
/** A saved cache older than this is dropped instead of shown. */
export const MAX_AGE = 7 * 24 * 60 * 60 * 1000;

/**
 * Only member-facing reads are kept for offline: the feed, spaces, chat, notifications and what they link to. Anything
 * with secrets (invite links, push tokens, join answers), admin tools, search and live rooms stays out of the file.
 */
const PERSISTED_ROOTS = new Set(["me", "communities", "bookmarks", "directory", "spaces", "courses", "feed", "posts", "comments", "chat", "events", "notifications", "community", "gamification"]);

/** The router segment an oRPC query key starts with (`[["feed", "list"], { input }]` is "feed"). */
const rootOf = (key: readonly unknown[]) => (Array.isArray(key[0]) ? String(key[0][0]) : undefined);

export function shouldPersist(query: Pick<Query, "queryKey" | "state">): boolean {
  // What is on screen is worth keeping even when the last refetch failed.
  if (query.state.status === "pending" || query.state.data === undefined || isGone(query.state.error)) return false;
  const root = rootOf(query.queryKey);
  return !!root && PERSISTED_ROOTS.has(root);
}

/**
 * Run `save` once, `delay` after the first change that is not yet saved. Waiting for a quiet moment instead never
 * saved: polls and live events keep arriving.
 */
export function throttled(save: () => void, delay: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  return {
    schedule: () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        save();
      }, delay);
    },
    flush: () => {
      cancel();
      save();
    },
    cancel,
  };
}

/** The device counts as offline only when the OS says there is no connection at all (a captive or LAN-only network still works). */
export const stateToOnline = (state: { isConnected?: boolean }) => state.isConnected !== false;

/** Infinite lists keep their first page: enough for a cold start offline, and the file stays small. */
export function trimPages(data: unknown): unknown {
  if (data && typeof data === "object" && Array.isArray((data as { pages?: unknown }).pages) && Array.isArray((data as { pageParams?: unknown }).pageParams)) {
    const d = data as { pages: unknown[]; pageParams: unknown[] };
    return { pages: d.pages.slice(0, 1), pageParams: d.pageParams.slice(0, 1) };
  }
  return data;
}

/**
 * JSON writes an infinite list's first page param (`undefined`: no cursor) as `null`, and a refetch would then send
 * `cursor: null`, which the API rejects: the list stayed on its restored page and never showed a new message.
 */
export function restoreFirstParam(data: unknown): unknown {
  if (data && typeof data === "object" && Array.isArray((data as { pageParams?: unknown }).pageParams)) {
    const d = data as { pageParams: unknown[] };
    return { ...d, pageParams: d.pageParams.map((p) => p ?? undefined) };
  }
  return data;
}

// The API's dates arrive as Date objects; JSON would turn them into strings the screens do not expect.
const DATE_TAG = "$date";
const replacer = function (this: Record<string, unknown>, key: string, value: unknown) {
  const raw = this[key];
  return raw instanceof Date ? { [DATE_TAG]: Number.isNaN(raw.getTime()) ? null : raw.toISOString() } : value;
};
const reviver = (_key: string, value: unknown) => {
  if (value && typeof value === "object" && DATE_TAG in value && Object.keys(value).length === 1) {
    const iso = (value as Record<string, unknown>)[DATE_TAG];
    return typeof iso === "string" ? new Date(iso) : new Date(Number.NaN);
  }
  return value;
};

type Saved = { version: number; savedAt: number; state: DehydratedState };

/** The cache as the text to write to disk, or null when there is nothing worth keeping (the file is then deleted). */
export function serializeCache(client: QueryClient, now = Date.now()): string | null {
  const state = dehydrate(client, { shouldDehydrateQuery: shouldPersist, shouldDehydrateMutation: () => false });
  if (state.queries.length === 0) return null;
  for (const q of state.queries) q.state = { ...q.state, data: trimPages(q.state.data), status: "success", error: null, fetchStatus: "idle" };
  return JSON.stringify({ version: CACHE_VERSION, savedAt: now, state } satisfies Saved, replacer);
}

/** The saved state, or null for text that is missing, damaged, from another version or too old. */
export function parseCache(raw: string | null, now = Date.now()): DehydratedState | null {
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw, reviver) as Partial<Saved>;
    if (saved.version !== CACHE_VERSION || typeof saved.savedAt !== "number" || !saved.state || !Array.isArray(saved.state.queries)) return null;
    if (now - saved.savedAt > MAX_AGE || saved.savedAt > now + 60_000) return null;
    for (const q of saved.state.queries) q.state.data = restoreFirstParam(q.state.data);
    return saved.state;
  } catch {
    return null;
  }
}

/** Fill the client from saved text; returns whether anything was restored. */
export function restoreCache(client: QueryClient, raw: string | null, now = Date.now()): boolean {
  const state = parseCache(raw, now);
  if (!state) return false;
  hydrate(client, state);
  return state.queries.length > 0;
}
