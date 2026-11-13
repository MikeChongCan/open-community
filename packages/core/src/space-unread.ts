import { and, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { schema, type Conn } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { viewableSpaceIds } from "./permissions";

const { actors, chatMessages, chatReadStates, chatRooms, posts, spaceMembers, spaceReadStates, spaces } = schema;

const CAP = 99;

/**
 * New things in each space since the viewer last looked, written by others: published posts after the
 * space's `lastReadAt`, or chat messages after the room's read marker. Before a first visit, only what
 * arrived after the viewer joined the community counts. Capped, so a long absence stays cheap.
 */
export async function spaceUnreadCounts(ctx: Ctx, list: { id: string; type: string }[]) {
  const counts = new Map<string, number>();
  const chatSpaceIds = list.filter((s) => s.type === "chat").map((s) => s.id);
  const postSpaceIds = list.filter((s) => s.type !== "chat" && s.type !== "members").map((s) => s.id);
  if (list.length === 0) return counts;
  const [me] = await ctx.db.select({ since: actors.createdAt }).from(actors).where(eq(actors.id, ctx.viewer.id));
  const since = me?.since ?? new Date(0);
  const [postRows, chatRows] = await Promise.all([
    postSpaceIds.length === 0
      ? []
      : ctx.db
          .select({ spaceId: posts.spaceId, n: sql<number>`count(*)::int` })
          .from(posts)
          .leftJoin(spaceReadStates, and(eq(spaceReadStates.spaceId, posts.spaceId), eq(spaceReadStates.actorId, ctx.viewer.id)))
          .where(
            and(
              inArray(posts.spaceId, postSpaceIds),
              eq(posts.status, "published"),
              isNull(posts.deletedAt),
              ne(posts.authorId, ctx.viewer.id),
              gt(sql`coalesce(${posts.publishedAt}, ${posts.createdAt})`, sql`coalesce(${spaceReadStates.lastReadAt}, ${since.toISOString()}::timestamptz)`),
            ),
          )
          .groupBy(posts.spaceId),
    chatSpaceIds.length === 0
      ? []
      : ctx.db
          .select({ spaceId: chatRooms.spaceId, n: sql<number>`count(*)::int` })
          .from(chatMessages)
          .innerJoin(chatRooms, eq(chatRooms.id, chatMessages.roomId))
          .leftJoin(chatReadStates, and(eq(chatReadStates.roomId, chatMessages.roomId), eq(chatReadStates.actorId, ctx.viewer.id)))
          .where(
            and(
              inArray(chatRooms.spaceId, chatSpaceIds),
              ne(chatMessages.authorId, ctx.viewer.id),
              isNull(chatMessages.deletedAt),
              gt(chatMessages.createdAt, since),
              or(isNull(chatReadStates.lastReadMessageId), gt(chatMessages.id, chatReadStates.lastReadMessageId)),
            ),
          )
          .groupBy(chatRooms.spaceId),
  ]);
  for (const r of postRows) counts.set(r.spaceId, Math.min(r.n, CAP));
  for (const r of chatRows) if (r.spaceId) counts.set(r.spaceId, Math.min(r.n, CAP));
  return counts;
}

/** Opening a space: everything in it so far counts as read (chat spaces keep their own message marker). */
export async function markSpaceRead(ctx: Ctx, spaceId: string) {
  if (!(await viewableSpaceIds(ctx, [spaceId])).has(spaceId)) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  const now = new Date();
  await ctx.db
    .insert(spaceReadStates)
    .values({ spaceId, actorId: ctx.viewer.id, lastReadAt: now })
    .onConflictDoUpdate({ target: [spaceReadStates.spaceId, spaceReadStates.actorId], set: { lastReadAt: now } });
  return { ok: true as const };
}

/**
 * Of these actors (one per community the person belongs to), the ones with something unread in a space
 * they are in or that is open. Same rules as `spaceUnreadCounts`.
 */
export async function communitiesWithUnread(db: Conn, actorIds: string[]) {
  const unread = new Set<string>();
  if (actorIds.length === 0) return unread;
  const [postRows, chatRows] = await Promise.all([
    db
      .selectDistinct({ actorId: actors.id })
      .from(actors)
      .innerJoin(spaces, and(eq(spaces.communityId, actors.communityId), isNull(spaces.deletedAt)))
      .innerJoin(posts, and(eq(posts.spaceId, spaces.id), eq(posts.status, "published"), isNull(posts.deletedAt), ne(posts.authorId, actors.id)))
      .leftJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.actorId, actors.id)))
      .leftJoin(spaceReadStates, and(eq(spaceReadStates.spaceId, spaces.id), eq(spaceReadStates.actorId, actors.id)))
      .where(
        and(
          inArray(actors.id, actorIds),
          or(eq(spaces.visibility, "open"), sql`${spaceMembers.actorId} is not null`),
          ne(spaces.type, "chat"),
          gt(sql`coalesce(${posts.publishedAt}, ${posts.createdAt})`, sql`coalesce(${spaceReadStates.lastReadAt}, ${actors.createdAt})`),
        ),
      ),
    db
      .selectDistinct({ actorId: actors.id })
      .from(actors)
      .innerJoin(spaces, and(eq(spaces.communityId, actors.communityId), isNull(spaces.deletedAt), eq(spaces.type, "chat")))
      .innerJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.actorId, actors.id)))
      .innerJoin(chatRooms, eq(chatRooms.spaceId, spaces.id))
      .innerJoin(chatMessages, and(eq(chatMessages.roomId, chatRooms.id), ne(chatMessages.authorId, actors.id), isNull(chatMessages.deletedAt), gt(chatMessages.createdAt, actors.createdAt)))
      .leftJoin(chatReadStates, and(eq(chatReadStates.roomId, chatRooms.id), eq(chatReadStates.actorId, actors.id)))
      .where(and(inArray(actors.id, actorIds), or(isNull(chatReadStates.lastReadMessageId), gt(chatMessages.id, chatReadStates.lastReadMessageId)))),
  ]);
  for (const r of [...postRows, ...chatRows]) unread.add(r.actorId);
  return unread;
}
