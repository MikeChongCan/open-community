import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt } from "./_shared";
import { actors, postSort, spaces } from "./community";

/** pending: held for review (first post, flagged member, blocked word); rejected: a moderator turned it down. */
export const postStatus = pgEnum("post_status", ["draft", "scheduled", "pending", "published", "rejected"]);
/** Comments held for review work like posts: only their author (and moderators) see them until approved. */
export const commentStatus = pgEnum("comment_status", ["published", "pending", "rejected"]);
export const reactionSubject = pgEnum("reaction_subject", ["post", "comment", "message"]);
export const postSuggestionKind = pgEnum("post_suggestion_kind", ["topics", "title"]);
export const suggestionStatus = pgEnum("suggestion_status", ["pending", "accepted", "dismissed"]);

/** Rich text is stored as ProseMirror JSON; `bodyText` is the plain-text projection for search and previews. */
export type RichText = { type: "doc"; content?: unknown[] };

export const posts = pgTable(
  "posts",
  {
    id: id(),
    spaceId: uuid().notNull().references(() => spaces.id, { onDelete: "cascade" }),
    authorId: uuid().notNull().references(() => actors.id),
    /** Set when an agent acted on behalf of the author. */
    viaAgentId: uuid().references(() => actors.id),
    slug: text().notNull(),
    title: text(),
    body: jsonb().$type<RichText>().notNull(),
    bodyText: text().notNull().default(""),
    coverUrl: text(),
    /** Drafts and scheduled posts are for admins and moderators; members publish immediately. */
    status: postStatus().notNull().default("published"),
    /** For scheduled posts, when the worker publishes them. Can be backfilled (imports, moderators). */
    publishedAt: timestamp({ withTimezone: true }),
    /** Published time or the latest comment, for the "new activity" sort. */
    lastActivityAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Pinned to the top of its space. */
    pinnedAt: timestamp({ withTimezone: true }),
    /** Pinned to the sidebar's trending list. */
    featuredAt: timestamp({ withTimezone: true }),
    /** Closed: existing comments stay visible under a banner, nobody can add more. */
    commentsClosed: boolean("comments_disabled").notNull().default(false),
    /** The whole comment section is hidden from members (moderators still see it). */
    commentsHidden: boolean().notNull().default(false),
    /** Display settings: clients do not show the like count, or the author and time. */
    likesHidden: boolean().notNull().default(false),
    authorHidden: boolean().notNull().default(false),
    /** Kept out of the home feed and digests. */
    excludeFromFeed: boolean().notNull().default(false),
    /** The comment the author (or a moderator) marked as the answer; agents skip answered posts (see `agents.skipIfAnswered`). */
    acceptedCommentId: uuid(),
    /** The sender's own id for one attempt to send this, so a retry finds the row instead of adding another. Unique per author. */
    clientKey: uuid(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex().on(t.spaceId, t.slug),
    index().on(t.spaceId, t.publishedAt),
    index().on(t.status, t.publishedAt),
    /** Profile activity stream and heatmap. */
    index().on(t.authorId, t.createdAt),
    uniqueIndex("posts_author_client_key").on(t.authorId, t.clientKey).where(sql`${t.clientKey} is not null`),
    index("posts_search_idx").using("gin", sql`to_tsvector('simple', coalesce(${t.title}, '') || ' ' || ${t.bodyText})`),
  ],
);

export const comments = pgTable(
  "comments",
  {
    id: id(),
    postId: uuid().notNull().references(() => posts.id, { onDelete: "cascade" }),
    parentId: uuid().references((): AnyPgColumn => comments.id, { onDelete: "cascade" }),
    authorId: uuid().notNull().references(() => actors.id),
    viaAgentId: uuid().references(() => actors.id),
    body: jsonb().$type<RichText>().notNull(),
    bodyText: text().notNull().default(""),
    status: commentStatus().notNull().default("published"),
    /** As in `posts.clientKey`. */
    clientKey: uuid(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** When its author last changed the text (shown as "已编辑"). */
    editedAt: timestamp({ withTimezone: true }),
    /** Removed by its author, a moderator or a ban purge; one with replies stays in the thread as a placeholder. */
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index().on(t.postId, t.createdAt),
    index().on(t.authorId, t.createdAt),
    uniqueIndex("comments_author_client_key").on(t.authorId, t.clientKey).where(sql`${t.clientKey} is not null`),
  ],
);

export const reactions = pgTable(
  "reactions",
  {
    subjectType: reactionSubject().notNull(),
    subjectId: uuid().notNull(),
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    emoji: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.subjectType, t.subjectId, t.actorId, t.emoji] })],
);

/** People following a post hear about every new comment on it (a system notification; unfollow to stop). Authors follow their own posts. */
export const postFollows = pgTable(
  "post_follows",
  {
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    postId: uuid().notNull().references(() => posts.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.actorId, t.postId] }), index().on(t.postId)],
);

/** Per-space topics (at most 10). Admin-only topics can only be picked by admins and moderators. */
export const topics = pgTable(
  "topics",
  {
    id: id(),
    spaceId: uuid().notNull().references(() => spaces.id, { onDelete: "cascade" }),
    name: text().notNull(),
    position: integer().notNull().default(0),
    adminOnly: boolean().notNull().default(false),
    /** Sort used when members filter by this topic; null falls back to the space's. */
    defaultSort: postSort(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex().on(t.spaceId, t.name)],
);

/** Up to 5 topics per post, all from the post's space. */
export const postTopics = pgTable(
  "post_topics",
  {
    postId: uuid().notNull().references(() => posts.id, { onDelete: "cascade" }),
    topicId: uuid().notNull().references(() => topics.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.postId, t.topicId] }), index().on(t.topicId)],
);

/**
 * Changes proposed by agents (AI topic tagging, title rewrites) or moderators. They never edit the post
 * themselves: a person accepts (which applies the change) or dismisses them.
 */
export const postSuggestions = pgTable(
  "post_suggestions",
  {
    id: id(),
    postId: uuid().notNull().references(() => posts.id, { onDelete: "cascade" }),
    kind: postSuggestionKind().notNull(),
    /** topics: `{ topicIds }`; title: `{ title }`. */
    value: jsonb().$type<{ topicIds?: string[]; title?: string }>().notNull(),
    reason: text(),
    status: suggestionStatus().notNull().default("pending"),
    suggestedById: uuid().notNull().references(() => actors.id),
    viaAgentId: uuid().references(() => actors.id),
    reviewedById: uuid().references(() => actors.id),
    reviewedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.status, t.createdAt), index().on(t.postId)],
);
