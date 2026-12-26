import { and, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { schema } from "@terminus/db";
import { previewText } from "@terminus/contract/richtext";
import type { Ctx } from "./context";
import type { ActorSummary } from "./actors";
import { commentSeenByViewer } from "./comment-visibility";
import { authorVisible } from "./post-privacy";

const { comments, posts } = schema;

/** How far back the faces go: people who replied before a post's latest this-many replies are not named. */
const RECENT = 30;
const PEOPLE = 3;
const EXCERPT = 140;

export type Replies = { authorIds: string[]; excerpt: string; createdAt: Date };

/**
 * The latest replies under each of these posts, as far as the viewer may know them, in one query. The caller passes only
 * posts whose comment section the viewer sees. A hidden author's own replies are left out: their name beside the post
 * would tell who wrote it.
 */
export async function latestReplies(ctx: Ctx, postIds: string[]): Promise<Map<string, Replies>> {
  if (postIds.length === 0) return new Map();
  const known = authorVisible(ctx);
  const recent = ctx.db
    .select({ id: comments.id, authorId: comments.authorId, bodyText: comments.bodyText, createdAt: comments.createdAt })
    .from(comments)
    .where(
      and(
        eq(comments.postId, posts.id),
        isNull(comments.deletedAt),
        eq(comments.status, "published"),
        ...commentSeenByViewer(ctx),
        known ? or(known, and(ne(comments.authorId, posts.authorId), sql`${comments.authorId} is distinct from ${posts.viaAgentId}`)) : undefined,
      ),
    )
    // The order of the (post, time) index; ids are time-ordered and break ties.
    .orderBy(desc(comments.createdAt), desc(comments.id))
    .limit(RECENT)
    .as("recent");
  const rows = await ctx.db
    .select({ postId: posts.id, authorId: recent.authorId, bodyText: recent.bodyText, createdAt: recent.createdAt })
    .from(posts)
    .innerJoinLateral(recent, sql`true`)
    .where(inArray(posts.id, postIds))
    .orderBy(posts.id, desc(recent.createdAt), desc(recent.id));
  const out = new Map<string, Replies>();
  for (const row of rows) {
    const found = out.get(row.postId);
    if (!found) out.set(row.postId, { authorIds: [row.authorId], excerpt: excerptOf(row.bodyText), createdAt: row.createdAt });
    else if (found.authorIds.length < PEOPLE && !found.authorIds.includes(row.authorId)) found.authorIds.push(row.authorId);
  }
  return out;
}

const excerptOf = (bodyText: string) => {
  const text = previewText(bodyText).replace(/\s+/g, " ").trim();
  return text.length > EXCERPT ? `${text.slice(0, EXCERPT)}…` : text;
};

/** The contract's `Discussion`, or null when no reply the viewer may see is left. */
export function discussionOf(replies: Replies | undefined, actors: Map<string, ActorSummary>) {
  if (!replies) return null;
  const people = replies.authorIds.map((id) => actors.get(id)!);
  return { people, lastReply: { author: people[0]!, excerpt: replies.excerpt, createdAt: replies.createdAt } };
}
