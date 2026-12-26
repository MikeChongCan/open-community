import { and, eq, inArray, not, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { schema, type Conn } from "@terminus/db";
import type { NotificationCategory } from "@terminus/contract/notification-types";
import type { Ctx } from "./context";
import { authorVisible, namingHiddenAuthorTo } from "./post-privacy";

const { actorBlocks, actors, eventRsvps, events, posts } = schema;

/**
 * Blocking someone hides what they write from the blocker everywhere: feeds, post pages, comments, chat, mentions and
 * notifications (App Store guideline 1.2). They are not told. This is the filter for a column holding an author.
 */
export const notBlockedByViewer = (ctx: Pick<Ctx, "viewer">, author: AnyColumn | SQL): SQL =>
  sql`not exists (select 1 from ${actorBlocks} where ${actorBlocks.blockerId} = ${ctx.viewer.id} and ${actorBlocks.blockedId} = ${author})`;

/**
 * The same filter for `posts` rows. A post whose author is hidden from the viewer stays: if it went away, blocking
 * people one by one would tell who wrote it.
 */
export function postNotBlockedByViewer(ctx: Pick<Ctx, "db" | "viewer">): SQL | undefined {
  const known = authorVisible(ctx);
  const open = notBlockedByViewer(ctx, posts.authorId);
  return known ? or(open, not(known)) : open;
}

/**
 * Of these (reader, event) pairs, the ones where `postNotBlockedByViewer` closes the event to the reader, keyed
 * `readerId:eventId`, with the reader's own answer: whoever holds a place there must still see that and give it up.
 */
export async function closedEvents(db: Conn, pairs: { readerId: string; eventId: string }[]) {
  if (pairs.length === 0) return new Map<string, (typeof eventRsvps.$inferSelect)["status"] | null>();
  const wanted = new Set(pairs.map((p) => `${p.readerId}:${p.eventId}`));
  const rows = await db
    .select({ reader: { id: actors.id, kind: actors.kind, role: actors.role }, eventId: events.postId, authorId: posts.authorId, rsvp: eventRsvps.status })
    .from(actorBlocks)
    .innerJoin(actors, eq(actors.id, actorBlocks.blockerId))
    .innerJoin(posts, eq(posts.authorId, actorBlocks.blockedId))
    .innerJoin(events, eq(events.postId, posts.id))
    .leftJoin(eventRsvps, and(eq(eventRsvps.eventId, events.postId), eq(eventRsvps.actorId, actorBlocks.blockerId)))
    .where(and(inArray(actorBlocks.blockerId, [...new Set(pairs.map((p) => p.readerId))]), inArray(posts.id, [...new Set(pairs.map((p) => p.eventId))])));
  const blocked = rows.map((r) => ({ ...r, id: `${r.reader.id}:${r.eventId}`, actorId: r.authorId, subjectType: "event", subjectId: r.eventId })).filter((r) => wanted.has(r.id));
  const unaware = await namingHiddenAuthorTo(db, blocked);
  return new Map(blocked.filter((r) => !unaware.has(r.id)).map((r) => [r.id, r.rsvp]));
}

/** Everyone the viewer blocked. */
export async function blockedByViewer(ctx: Pick<Ctx, "db" | "viewer">) {
  const rows = await ctx.db.select({ id: actorBlocks.blockedId }).from(actorBlocks).where(eq(actorBlocks.blockerId, ctx.viewer.id));
  return new Set(rows.map((r) => r.id));
}

/** Notifications a block silences: everything but moderation queues and system notices, which staff and the person need. */
export const silencedByBlocks = (category: NotificationCategory) => category !== "moderation" && category !== "system";
