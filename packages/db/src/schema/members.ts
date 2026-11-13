import { sql } from "drizzle-orm";
import { boolean, check, doublePrecision, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt } from "./_shared";
import { inviteLinks } from "./access";
import { actors, communities } from "./community";

/**
 * Custom profile field types. `headline` is the one-line tagline under a member's name (kept in
 * `actors.headline` too); `location` stores a label and, when the member shares it, coordinates for "near me".
 */
export const profileFieldType = pgEnum("profile_field_type", ["short_text", "long_text", "dropdown", "link", "number", "multi_select", "location", "headline"]);

export const profileFields = pgTable(
  "profile_fields",
  {
    id: id(),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    type: profileFieldType().notNull(),
    label: text().notNull(),
    /** Help text under the input. */
    description: text(),
    /** Choices of dropdown and multi-select fields. */
    options: jsonb().$type<string[]>().notNull().default([]),
    required: boolean().notNull().default(false),
    /** Asked on the sign-up (join) form and in onboarding. */
    onSignup: boolean().notNull().default(false),
    /** Off: only admins fill it in. */
    memberEditable: boolean().notNull().default(true),
    /** Seen only by admins (and the member it belongs to); never returned to agents, never a directory filter for members. */
    adminOnly: boolean().notNull().default(false),
    /** Shown on the profile page (and usable as a directory filter when not admin-only). */
    showOnProfile: boolean().notNull().default(true),
    position: integer().notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.communityId, t.position)],
);

export type LocationValue = { label: string; lat?: number | null; lng?: number | null };
/** Text for text-like fields, a number, the chosen options of a multi-select, or a location. */
export type ProfileFieldValue = string | number | string[] | LocationValue;

export const profileFieldValues = pgTable(
  "profile_field_values",
  {
    fieldId: uuid().notNull().references(() => profileFields.id, { onDelete: "cascade" }),
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    value: jsonb().$type<ProfileFieldValue>().notNull(),
    /** Location fields: coordinates for "near me" (null when the member gave only a place name). */
    lat: doublePrecision(),
    lng: doublePrecision(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.fieldId, t.actorId] }), index().on(t.actorId)],
);

/** A label admins give members ("🏆 九月之星"): icon, colour, name; public or seen by admins only. */
export const memberTags = pgTable(
  "member_tags",
  {
    id: id(),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    name: text().notNull(),
    emoji: text(),
    imageUrl: text(),
    /** Background colour, `#RRGGBB`. */
    color: text().notNull().default("#F3F1EC"),
    isPublic: boolean().notNull().default(true),
    position: integer().notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.communityId, t.position), check("member_tags_one_icon", sql`num_nonnulls(${t.emoji}, ${t.imageUrl}) <= 1`)],
);

export const memberTagAssignments = pgTable(
  "member_tag_assignments",
  {
    tagId: uuid().notNull().references(() => memberTags.id, { onDelete: "cascade" }),
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    assignedById: uuid().references(() => actors.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.tagId, t.actorId] }), index().on(t.actorId)],
);

/** Tags everyone who joins through an invite link gets. */
export const inviteLinkTags = pgTable(
  "invite_link_tags",
  {
    inviteLinkId: uuid().notNull().references(() => inviteLinks.id, { onDelete: "cascade" }),
    tagId: uuid().notNull().references(() => memberTags.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.inviteLinkId, t.tagId] })],
);

/** Following a member: hear when they post (notification category `following`). */
export const memberFollows = pgTable(
  "member_follows",
  {
    followerId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    followedId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.followerId, t.followedId] }), index().on(t.followedId), check("member_follows_not_self", sql`${t.followerId} <> ${t.followedId}`)],
);

