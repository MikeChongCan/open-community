import { and, eq, exists, inArray, or, sql, type SQL } from "drizzle-orm";
import { schema, type Conn } from "@terminus/db";
import type { Viewer } from "./context";
import { isStaff } from "./permissions";

const { posts, spaceMembers } = schema;

/**
 * An admin can hide a post's author (`author_hidden`) or its likes (`likes_hidden`). Hidden means the server does not
 * send it: every path that would name the author or count the likes asks here first.
 *
 * Who still sees them:
 * - people who moderate the post's space. Agents never do: they suggest changes, a person moderates.
 * - the post's author. It is their post, so they see it as theirs. They also see its like count: each like already
 *   reaches them as a notification, so withholding the number would hide nothing from them.
 */
type Reader = Pick<Viewer, "id" | "kind" | "role">;
type Who = { db: Conn; viewer: Reader };
type PostRef = Pick<typeof posts.$inferSelect, "authorId" | "spaceId">;

/** Of these (reader, space) pairs, a test for the ones where the reader may moderate posts: people only, agents suggest instead. */
async function moderation(db: Conn, pairs: { reader: Reader; spaceId: string }[]) {
  const people = pairs.filter((p) => p.reader.kind === "human" && !isStaff({ viewer: p.reader }));
  const rows = people.length
    ? await db
        .select({ actorId: spaceMembers.actorId, spaceId: spaceMembers.spaceId })
        .from(spaceMembers)
        .where(
          and(
            inArray(spaceMembers.actorId, [...new Set(people.map((p) => p.reader.id))]),
            inArray(spaceMembers.spaceId, [...new Set(people.map((p) => p.spaceId))]),
            inArray(spaceMembers.role, ["admin", "moderator"]),
          ),
        )
    : [];
  const own = new Set(rows.map((r) => `${r.actorId}:${r.spaceId}`));
  return (reader: Reader, spaceId: string) => reader.kind === "human" && (isStaff({ viewer: reader }) || own.has(`${reader.id}:${spaceId}`));
}

/** Spaces (of the given ones) where the viewer may moderate posts: people only, agents suggest instead. */
export async function moderatedSpaceIds(who: Who, spaceIds: string[]) {
  const ids = [...new Set(spaceIds)];
  const moderates = await moderation(who.db, ids.map((spaceId) => ({ reader: who.viewer, spaceId })));
  return new Set(ids.filter((id) => moderates(who.viewer, id)));
}

const seesHidden = (who: Who, post: PostRef, moderated: ReadonlySet<string>) => post.authorId === who.viewer.id || moderated.has(post.spaceId);

/** Whether the viewer may know who wrote the post. `moderated`: the result of `moderatedSpaceIds` for its space. */
export const seesAuthor = (who: Who, post: PostRef & { authorHidden: boolean }, moderated: ReadonlySet<string>) => !post.authorHidden || seesHidden(who, post, moderated);

/** Whether the viewer may know how many people liked the post. */
export const seesLikes = (who: Who, post: PostRef & { likesHidden: boolean }, moderated: ReadonlySet<string>) => !post.likesHidden || seesHidden(who, post, moderated);

/** The same rule inside a query on `posts`: undefined when the viewer moderates everywhere. */
function seesHiddenSql(who: Who): SQL | undefined {
  const mine = eq(posts.authorId, who.viewer.id);
  if (who.viewer.kind !== "human") return mine;
  if (isStaff(who)) return undefined;
  const moderates = who.db
    .select({ one: sql`1` })
    .from(spaceMembers)
    .where(and(eq(spaceMembers.spaceId, posts.spaceId), eq(spaceMembers.actorId, who.viewer.id), inArray(spaceMembers.role, ["admin", "moderator"])));
  return or(mine, exists(moderates));
}

/** `posts` rows whose author the viewer may know (undefined: all of them). */
export function authorVisible(who: Who): SQL | undefined {
  const allowed = seesHiddenSql(who);
  return allowed && or(eq(posts.authorHidden, false), allowed);
}

/** `posts` rows whose likes the viewer may know (undefined: all of them). */
export function likesVisible(who: Who): SQL | undefined {
  const allowed = seesHiddenSql(who);
  return allowed && or(eq(posts.likesHidden, false), allowed);
}

/** A notification as someone gets it who may not know its actor: no actor, and no "Sent by" (an agent's event reminder). */
export function withoutActor<T extends { actorId: string | null; data: Record<string, unknown> }>(row: T): T {
  const { sentBy: _, ...data } = row.data;
  return { ...row, actorId: null, data };
}

type ActorRow = { id: string; actorId: string | null; subjectType: string; subjectId: string };

/**
 * Of these rows about a post (or event) that name who acted, the ids of the ones that would tell the viewer who wrote
 * a post whose author is hidden from them.
 */
export const namingHiddenAuthor = (who: Who, rows: ActorRow[]) => namingHiddenAuthorTo(who.db, rows.map((r) => ({ ...r, reader: who.viewer })));

/** The same for rows that each have their own reader: two queries at most, however many people read them. */
export async function namingHiddenAuthorTo(db: Conn, rows: (ActorRow & { reader: Reader })[]) {
  const about = rows.filter((r) => r.actorId && r.actorId !== r.reader.id && (r.subjectType === "post" || r.subjectType === "event"));
  if (about.length === 0) return new Set<string>();
  const hidden = await db
    .select({ id: posts.id, spaceId: posts.spaceId, authorId: posts.authorId })
    .from(posts)
    .where(and(inArray(posts.id, [...new Set(about.map((r) => r.subjectId))]), eq(posts.authorHidden, true)));
  const postOf = new Map(hidden.map((p) => [p.id, p]));
  const naming = about.flatMap((r) => {
    const post = postOf.get(r.subjectId);
    return post && post.authorId === r.actorId ? [{ id: r.id, reader: r.reader, spaceId: post.spaceId }] : [];
  });
  const moderates = await moderation(db, naming);
  return new Set(naming.filter((r) => !moderates(r.reader, r.spaceId)).map((r) => r.id));
}
