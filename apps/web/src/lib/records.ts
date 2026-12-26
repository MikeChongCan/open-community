import type { QueryClient } from "@tanstack/react-query";

/*
 * One record (a post, a comment) sits in several cached answers: the feed, a space's list, its own page. These find
 * every copy by its id and change it in place, whatever the shape around it.
 */

type Data = Record<string, unknown>;
const isPlain = (value: unknown): value is Data => !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;

/** `data` with every record of this id passed through `change`; the same object when nothing changed. */
export function mapRecord(data: unknown, id: string, change: (record: Data) => Data): unknown {
  if (Array.isArray(data)) {
    const next = data.map((item) => mapRecord(item, id, change));
    return next.some((item, i) => item !== data[i]) ? next : data;
  }
  if (!isPlain(data)) return data;
  if (data.id === id) return change(data);
  let next: Data | undefined;
  for (const [key, value] of Object.entries(data)) {
    const mapped = mapRecord(value, id, change);
    if (mapped !== value) (next ??= { ...data })[key] = mapped;
  }
  return next ?? data;
}

export function holdsRecord(data: unknown, id: string): boolean {
  if (Array.isArray(data)) return data.some((item) => holdsRecord(item, id));
  if (!isPlain(data)) return false;
  return data.id === id || Object.values(data).some((value) => holdsRecord(value, id));
}

const holding = (id: string) => ({ predicate: (query: { state: { data: unknown } }) => holdsRecord(query.state.data, id) });

/**
 * Changes every cached copy of a record. Fetches that are on their way for those answers are cancelled, so they cannot
 * put the old value back.
 */
export function patchRecord(queryClient: QueryClient, id: string, change: (record: Data) => Data) {
  void queryClient.cancelQueries(holding(id));
  for (const query of queryClient.getQueryCache().findAll(holding(id))) {
    const next = mapRecord(query.state.data, id, change);
    // Only what changed is written, and it keeps its age.
    if (next !== query.state.data) queryClient.setQueryData(query.queryKey, next, { updatedAt: query.state.dataUpdatedAt });
  }
}

/** Refetches what shows this record now, and marks the rest to be refetched when next shown. */
export const refreshRecord = (queryClient: QueryClient, id: string) => queryClient.invalidateQueries(holding(id));

/** Marks every answer that holds this record, to be refetched when next shown: what is on screen is already right. */
export const staleRecord = (queryClient: QueryClient, id: string) => queryClient.invalidateQueries({ ...holding(id), refetchType: "none" });

type Reaction = { emoji: string; count: number | null; reactedByMe: boolean };

/**
 * The record with the viewer's own reaction `emoji` on or off. A count the viewer may not see stays null, and a total
 * (`likeCount`) moves with it where the record carries one.
 */
export function withReaction<T extends Data>(record: T, emoji: string, on: boolean): T {
  const reactions = record.reactions as Reaction[] | undefined;
  if (!reactions) return record;
  const mine = reactions.find((r) => r.emoji === emoji);
  if (!!mine?.reactedByMe === on) return record;
  const by = on ? 1 : -1;
  const hidden = record.likeCount === null;
  const next = mine
    ? reactions.map((r) => (r === mine ? { ...r, reactedByMe: on, count: r.count === null ? null : r.count + by } : r))
    : [...reactions, { emoji, count: hidden ? null : 1, reactedByMe: true }];
  return {
    ...record,
    reactions: next.filter((r) => r.count !== 0 && (r.count !== null || r.reactedByMe)),
    ...(typeof record.likeCount === "number" ? { likeCount: record.likeCount + by } : {}),
  };
}

type Poll = {
  totalVotes: number | null;
  options: { id: string; votes: number | null }[];
  myVote: { optionId: string; votedAt: Date; undoUntil: Date | null } | null;
};

/** The poll with the viewer's vote on `optionId`, or taken back (null). Counts they may not see stay null. */
export function withVote<P extends Poll>(poll: P, optionId: string | null, now = new Date()): P {
  const before = poll.myVote?.optionId ?? null;
  if (before === optionId) return poll;
  const by = (id: string) => (id === optionId ? 1 : 0) - (id === before ? 1 : 0);
  return {
    ...poll,
    totalVotes: poll.totalVotes === null ? null : poll.totalVotes + (optionId ? 1 : 0) - (before ? 1 : 0),
    options: poll.options.map((o) => (o.votes === null ? o : { ...o, votes: o.votes + by(o.id) })),
    // The server says how long it can be taken back; it arrives with the answer.
    myVote: optionId ? { optionId, votedAt: now, undoUntil: null } : null,
  };
}
