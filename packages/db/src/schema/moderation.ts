import { sql } from "drizzle-orm";
import { index, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id } from "./_shared";
import { actors, communities } from "./community";

/** One person blocking another: no 1:1 DMs either way, and the blocked person's content is hidden from the blocker (see `@terminus/core` blocks). Admins and moderators cannot be blocked. */
export const actorBlocks = pgTable(
  "actor_blocks",
  {
    blockerId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    blockedId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.blockerId, t.blockedId] }), index().on(t.blockedId)],
);

export const reportSubject = pgEnum("report_subject", ["message", "post", "comment", "member"]);
export const reportReason = pgEnum("report_reason", ["harassment", "spam", "guidelines", "other"]);
export const reportStatus = pgEnum("report_status", ["open", "resolved", "dismissed"]);
/** What a moderator does about a report (or what an agent suggests): hide the content, warn, flag or ban the person. */
export const moderationAction = pgEnum("moderation_action", ["remove", "warn", "flag", "ban"]);
export const riskLevel = pgEnum("risk_level", ["low", "medium", "high"]);

/**
 * The report queue: anything a member flags for admins and moderators (messages, posts, comments,
 * members). What was reported is copied into `snapshot`, so the report stays readable after edits or
 * deletion.
 */
export const reports = pgTable(
  "reports",
  {
    id: id(),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    subjectType: reportSubject().notNull(),
    subjectId: uuid().notNull(),
    reason: reportReason().notNull(),
    note: text(),
    reporterId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    /** The person whose content (or self) was reported. */
    subjectActorId: uuid().references(() => actors.id, { onDelete: "set null" }),
    snapshot: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    status: reportStatus().notNull().default("open"),
    reviewedById: uuid().references(() => actors.id, { onDelete: "set null" }),
    reviewedAt: timestamp({ withTimezone: true }),
    reviewNote: text(),
    /** Agent suggestions (approval cards): what the agent recommends and how risky it thinks this is. */
    suggestedAction: moderationAction(),
    risk: riskLevel(),
    /** What the reviewer did when resolving it. */
    actionTaken: moderationAction(),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.communityId, t.status, t.createdAt),
    uniqueIndex("reports_one_open_per_reporter").on(t.reporterId, t.subjectType, t.subjectId).where(sql`${t.status} = 'open'`),
  ],
);

export const reviewSubject = pgEnum("review_subject", ["post", "comment"]);
/**
 * Why content was held: a new member's first post, a member flagged "posts need approval", a blocked word, or an
 * agent whose posts or comments need a person's approval (its approval rules).
 */
export const reviewReason = pgEnum("review_reason", ["first_post", "flagged_member", "keyword", "agent_approval"]);
export const reviewStatus = pgEnum("review_status", ["pending", "approved", "rejected"]);

/**
 * Posts and comments held for review before anyone but their author and moderators sees them. One row per
 * held item; approving publishes it, rejecting keeps it hidden (the author sees the note). Either can be undone.
 */
export const contentReviews = pgTable(
  "content_reviews",
  {
    id: id(),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    subjectType: reviewSubject().notNull(),
    subjectId: uuid().notNull(),
    authorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    reasons: jsonb().$type<("first_post" | "flagged_member" | "keyword" | "agent_approval")[]>().notNull(),
    /** Blocked words the content matched. */
    matchedWords: jsonb().$type<string[]>().notNull().default([]),
    status: reviewStatus().notNull().default("pending"),
    reviewedById: uuid().references(() => actors.id, { onDelete: "set null" }),
    reviewedAt: timestamp({ withTimezone: true }),
    /** Shown to the author when rejected. */
    note: text(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex().on(t.subjectType, t.subjectId), index().on(t.communityId, t.status, t.createdAt)],
);

/**
 * The moderation log: every moderation decision (reviews, reports, warnings, flags, bans, removals,
 * restores, settings). `payload.removed` lists content a decision soft-deleted, so it can be restored;
 * `undoneAt` marks decisions taken back.
 */
export const moderationLog = pgTable(
  "moderation_log",
  {
    id: id(),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    actorId: uuid().notNull().references(() => actors.id),
    viaAgentId: uuid().references(() => actors.id),
    action: text().notNull(),
    subjectType: text().notNull(),
    subjectId: uuid().notNull(),
    /** The member the decision is about (author of the content, or the member themselves). */
    targetActorId: uuid().references(() => actors.id, { onDelete: "set null" }),
    note: text(),
    payload: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    undoneAt: timestamp({ withTimezone: true }),
    undoneById: uuid().references(() => actors.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.communityId, t.id), index().on(t.targetActorId, t.id)],
);
