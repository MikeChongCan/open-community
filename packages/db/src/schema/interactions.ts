import { sql } from "drizzle-orm";
import { boolean, index, integer, pgEnum, pgTable, primaryKey, text, timestamp, uuid, vector } from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt } from "./_shared";
import { actors, communities } from "./community";
import { posts } from "./content";

/**
 * A poll in a post (one per post): up to 5 options, single choice. Options are locked once anyone voted.
 * With a deadline the poll closes by itself and the worker tells its creator (`closedNotifiedAt`).
 */
export const polls = pgTable("polls", {
  postId: uuid()
    .primaryKey()
    .references(() => posts.id, { onDelete: "cascade" }),
  question: text().notNull(),
  closesAt: timestamp({ withTimezone: true }),
  /** Off: only the creator, admins and moderators see the counts. */
  membersSeeResults: boolean().notNull().default(true),
  closedNotifiedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const pollOptions = pgTable(
  "poll_options",
  {
    id: id(),
    postId: uuid()
      .notNull()
      .references(() => polls.postId, { onDelete: "cascade" }),
    position: integer().notNull().default(0),
    label: text().notNull(),
  },
  (t) => [index().on(t.postId, t.position)],
);

/** One vote per person and poll; it can be taken back within a few seconds (see `@terminus/core` polls). */
export const pollVotes = pgTable(
  "poll_votes",
  {
    postId: uuid()
      .notNull()
      .references(() => polls.postId, { onDelete: "cascade" }),
    optionId: uuid()
      .notNull()
      .references(() => pollOptions.id, { onDelete: "cascade" }),
    actorId: uuid()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.postId, t.actorId] }), index().on(t.optionId)],
);

/** A member's last searches (the search page and ⌘K show five). */
export const recentSearches = pgTable(
  "recent_searches",
  {
    actorId: uuid()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    query: text().notNull(),
    searchedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.actorId, t.query] }), index().on(t.actorId, t.searchedAt)],
);

export const embeddingSubject = pgEnum("embedding_subject", ["post", "comment", "lesson"]);

/**
 * The semantic index: one vector per published post, comment and lesson. Only content every reader of its
 * space or course may see is embedded; held, rejected, deleted and hidden content is removed (the worker
 * keeps it in sync, and queries check access again). `contentHash` says which text was embedded.
 */
export const searchEmbeddings = pgTable(
  "search_embeddings",
  {
    subjectType: embeddingSubject().notNull(),
    subjectId: uuid().notNull(),
    communityId: uuid()
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    contentHash: text().notNull(),
    model: text().notNull(),
    embedding: vector({ dimensions: 1024 }).notNull(),
    embeddedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.subjectType, t.subjectId] }),
    index().on(t.communityId, t.subjectType),
    index("search_embeddings_vector_idx").using("hnsw", sql`${t.embedding} vector_cosine_ops`),
  ],
);

/** AI summaries of long posts, shared by every reader; recomputed when the post or its visible comments change. */
export const postSummaries = pgTable("post_summaries", {
  postId: uuid()
    .primaryKey()
    .references(() => posts.id, { onDelete: "cascade" }),
  contentHash: text().notNull(),
  summary: text().notNull(),
  /** False: an extractive summary (no language model configured). */
  generated: boolean().notNull(),
  createdAt: createdAt(),
});
