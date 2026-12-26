/**
 * Change one thing wherever it is cached: a post sits in the feed, its space, its own page; a member in the
 * directory and on a profile. Pure: the patches say which object they mean and what changes in it, and every
 * object nothing changed in stays the same object (so only the rows that changed redraw). Each patch sets a state
 * rather than flipping it, so applying it twice, or undoing it, is exact.
 */

type Obj = Record<string, unknown>;
export type Patch = (object: Obj) => Obj;

const isPlain = (value: object) => {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

export function patchTree<T>(data: T, patch: Patch): T {
  if (Array.isArray(data)) {
    const next = data.map((item) => patchTree(item, patch));
    return (next.some((item, i) => item !== data[i]) ? next : data) as T;
  }
  if (!data || typeof data !== "object" || !isPlain(data)) return data;
  let next: Obj | null = null;
  for (const [key, value] of Object.entries(data as Obj)) {
    const patched = patchTree(value, patch);
    if (patched !== value) (next ??= { ...(data as Obj) })[key] = patched;
  }
  return patch(next ?? (data as Obj)) as T;
}

type Reaction = { emoji: string; count: number | null; reactedByMe: boolean };

/**
 * My reaction `emoji` on a post, comment or message: on or off, with its count. Where likes are hidden from the viewer
 * (`likeCount` is null and the server sends only their own reaction, uncounted), nothing gains a number.
 */
export function reactionPatch(id: string, emoji: string, on: boolean): Patch {
  return (o) => {
    if (o.id !== id || !Array.isArray(o.reactions)) return o;
    const list = o.reactions as Reaction[];
    const found = list.find((r) => r.emoji === emoji);
    if ((found?.reactedByMe ?? false) === on) return o;
    const hidden = o.likeCount === null;
    const step = on ? 1 : -1;
    const changed = (r: Reaction): Reaction[] => {
      // An uncounted entry is only there for my own reaction.
      if (r.count === null) return on ? [{ ...r, reactedByMe: true }] : [];
      const count = r.count + step;
      return count > 0 ? [{ ...r, reactedByMe: on, count }] : [];
    };
    const reactions = found ? list.flatMap((r) => (r === found ? changed(r) : [r])) : [...list, { emoji, count: hidden ? null : 1, reactedByMe: true }];
    const total = typeof o.likeCount === "number" ? { likeCount: Math.max(0, o.likeCount + step) } : null;
    return { ...o, ...total, reactions };
  };
}

/** A yes/no of one thing: `bookmarked`, a post's `following`. */
export function flagPatch(id: string, field: string, value: boolean): Patch {
  return (o) => (o.id === id && typeof o[field] === "boolean" && o[field] !== value ? { ...o, [field]: value } : o);
}

/** A row of the saved list, hidden while it is being unsaved (and shown again if that fails). */
export function savedRowPatch(kind: string, subjectId: string, saved: boolean): Patch {
  return (o) => (o.kind === kind && o.subjectId === subjectId && !!o.unsaved === saved ? { ...o, unsaved: !saved } : o);
}

/** Whether I follow a member, in the directory (`{actor, isFollowing}`) and on their profile. */
export function memberFollowPatch(actorId: string, on: boolean): Patch {
  return (o) => {
    const actor = o.actor as Obj | undefined;
    if ((actor?.id !== actorId && o.id !== actorId) || typeof o.isFollowing !== "boolean" || o.isFollowing === on) return o;
    const count = typeof o.followerCount === "number" ? { followerCount: Math.max(0, o.followerCount + (on ? 1 : -1)) } : null;
    return { ...o, ...count, isFollowing: on };
  };
}

type Poll = { totalVotes: number | null; options: { id: string; votes: number | null }[]; myVote: { optionId: string; votedAt: Date; undoUntil: Date | null } | null };

/** How long the server lets a vote be taken back. */
const UNDO_MS = 15_000;

/** My vote on a post's poll: an option, or null (taken back). */
export function pollPatch(postId: string, optionId: string | null, now: Date = new Date()): Patch {
  return (o) => {
    const poll = o.poll as Poll | null | undefined;
    if (o.id !== postId || !poll) return o;
    const before = poll.myVote?.optionId ?? null;
    if (before === optionId) return o;
    const moved = (id: string) => (id === optionId ? 1 : id === before ? -1 : 0);
    return {
      ...o,
      poll: {
        ...poll,
        totalVotes: poll.totalVotes === null ? null : poll.totalVotes + (optionId ? 1 : 0) - (before ? 1 : 0),
        options: poll.options.map((option) => (option.votes === null || !moved(option.id) ? option : { ...option, votes: Math.max(0, option.votes + moved(option.id)) })),
        myVote: optionId ? { optionId, votedAt: now, undoUntil: new Date(now.getTime() + UNDO_MS) } : null,
      },
    };
  };
}

export type RsvpStatus = "going" | "not_going" | "waitlist" | null;

/** What saying yes gets me: the waitlist when the event is full. */
export const rsvpOnJoin = (event: { full: boolean }): RsvpStatus => (event.full ? "waitlist" : "going");

/** My answer to an event, on the event and on its post. */
export function rsvpPatch(eventId: string, status: RsvpStatus): Patch {
  return (o) => {
    if (o.id !== eventId) return o;
    const post = o.event as Obj | null | undefined;
    if (post && "rsvp" in post) return post.rsvp === status ? o : { ...o, event: { ...post, rsvp: status } };
    const viewer = o.viewer as Obj | undefined;
    if (!viewer || !("rsvp" in viewer)) return o;
    const before = viewer.rsvp as RsvpStatus;
    if (before === status) return o;
    const count = (kind: "going" | "waitlist", value: unknown) => (typeof value === "number" ? Math.max(0, value + (status === kind ? 1 : 0) - (before === kind ? 1 : 0)) : value);
    return { ...o, goingCount: count("going", o.goingCount), waitlistCount: count("waitlist", o.waitlistCount), viewer: { ...viewer, rsvp: status } };
  };
}
