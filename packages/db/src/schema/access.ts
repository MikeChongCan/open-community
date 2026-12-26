import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt } from "./_shared";
import { actors, communities, spaceGroups, spaces } from "./community";

/**
 * Access groups bundle spaces, on top of each space's own visibility; they grant no roles.
 * Entry points (default access, invites, imports, later paywalls) add members to groups.
 */
export const accessGroups = pgTable(
  "access_groups",
  {
    id: id(),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    name: text().notNull(),
    description: text(),
    /** Every newly admitted member is added to default groups. */
    isDefault: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex().on(t.communityId, t.name)],
);

/** One space (static) or a whole space group (dynamic: spaces added to the group later are included). */
export const accessGroupSpaces = pgTable(
  "access_group_spaces",
  {
    id: id(),
    accessGroupId: uuid().notNull().references(() => accessGroups.id, { onDelete: "cascade" }),
    spaceId: uuid().references(() => spaces.id, { onDelete: "cascade" }),
    spaceGroupId: uuid().references(() => spaceGroups.id, { onDelete: "cascade" }),
  },
  (t) => [
    uniqueIndex().on(t.accessGroupId, t.spaceId),
    uniqueIndex().on(t.accessGroupId, t.spaceGroupId),
    check("access_group_spaces_one_target", sql`num_nonnulls(${t.spaceId}, ${t.spaceGroupId}) = 1`),
  ],
);

/** self: joined a free group themselves; purchase: bought it (one-time or a subscription, written by a payment module such as commerce-stripe). */
export const accessGrantSource = pgEnum("access_grant_source", ["manual", "default", "invite", "import", "paywall", "self", "purchase"]);

export const accessGroupMembers = pgTable(
  "access_group_members",
  {
    accessGroupId: uuid().notNull().references(() => accessGroups.id, { onDelete: "cascade" }),
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    source: accessGrantSource().notNull().default("manual"),
    addedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.accessGroupId, t.actorId] }), index().on(t.actorId)],
);

export const joinQuestionKind = pgEnum("join_question_kind", ["text", "choice", "email"]);

/** Up to three questions applicants answer when the community requires approval. */
export const joinQuestions = pgTable("join_questions", {
  id: id(),
  communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
  position: integer().notNull().default(0),
  kind: joinQuestionKind().notNull().default("text"),
  prompt: text().notNull(),
  options: jsonb().$type<string[]>().notNull().default([]),
  required: boolean().notNull().default(true),
  createdAt: createdAt(),
});

export const joinRequestStatus = pgEnum("join_request_status", ["pending", "approved", "rejected"]);

export type JoinAnswer = { questionId: string; prompt: string; answer: string };
/** An agent (or moderator) recommendation shown on the approval card; only a human admin decides. */
export type JoinSuggestion = { verdict: "approve" | "reject"; reason: string; actorId: string; at: string };

export const joinRequests = pgTable(
  "join_requests",
  {
    id: id(),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    status: joinRequestStatus().notNull().default("pending"),
    /** Snapshot of the questions as asked, so later edits to questions keep old answers readable. */
    answers: jsonb().$type<JoinAnswer[]>().notNull().default([]),
    suggestion: jsonb().$type<JoinSuggestion>(),
    reviewedById: uuid().references(() => actors.id, { onDelete: "set null" }),
    reviewNote: text(),
    reviewedAt: timestamp({ withTimezone: true }),
    /** After a rejection, when the applicant may apply again (null = never). */
    reapplyAfter: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.communityId, t.status, t.createdAt),
    uniqueIndex("join_requests_one_pending").on(t.actorId).where(sql`${t.status} = 'pending'`),
  ],
);

/**
 * A shareable sign-up link. Joining through it skips approval and invite-only (and the waitlist), and adds the link's
 * access groups (source `invite`) and member tags. Revoked, expired or used-up links stop working. A link bound to an
 * email (a waitlist invitation) works only for an account with that email.
 */
export const inviteLinks = pgTable(
  "invite_links",
  {
    id: id(),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    token: text().notNull().unique(),
    /** Admin-facing name, e.g. "Spring cohort". */
    label: text(),
    /** Lowercased: only an account with this email may sign up with or accept the link. Null: anyone with the link. */
    email: text(),
    expiresAt: timestamp({ withTimezone: true }),
    /** Null = unlimited. */
    maxUses: integer(),
    useCount: integer().notNull().default(0),
    revokedAt: timestamp({ withTimezone: true }),
    createdById: uuid().references(() => actors.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.communityId, t.createdAt), index().on(t.communityId, t.email)],
);

export const inviteLinkAccessGroups = pgTable(
  "invite_link_access_groups",
  {
    inviteLinkId: uuid().notNull().references(() => inviteLinks.id, { onDelete: "cascade" }),
    accessGroupId: uuid().notNull().references(() => accessGroups.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.inviteLinkId, t.accessGroupId] })],
);

/**
 * A request to join a private space. Community staff and the space's own admins and moderators decide;
 * the same reapply rule as community join requests applies after a rejection.
 */
export const spaceJoinRequests = pgTable(
  "space_join_requests",
  {
    id: id(),
    spaceId: uuid().notNull().references(() => spaces.id, { onDelete: "cascade" }),
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    status: joinRequestStatus().notNull().default("pending"),
    message: text(),
    reviewedById: uuid().references(() => actors.id, { onDelete: "set null" }),
    reviewNote: text(),
    reviewedAt: timestamp({ withTimezone: true }),
    /** After a rejection, when the member may ask again (null = never). */
    reapplyAfter: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.spaceId, t.status, t.createdAt),
    index().on(t.actorId, t.spaceId),
    uniqueIndex("space_join_requests_one_pending").on(t.spaceId, t.actorId).where(sql`${t.status} = 'pending'`),
  ],
);
