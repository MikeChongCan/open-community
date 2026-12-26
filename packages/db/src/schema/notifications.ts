import { boolean, index, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { createdAt, updatedAt } from "./_shared";
import { actors, communities } from "./community";

/** A preference row: a notification category (`key` = category) or a space's new posts (`key` = space id). */
export const notificationPrefScope = pgEnum("notification_pref_scope", ["category", "space"]);
export const digestKind = pgEnum("digest_kind", ["daily", "weekly"]);
export const digestStatus = pgEnum("digest_status", ["sent", "skipped"]);

const channels = () => ({
  inApp: boolean().notNull(),
  email: boolean().notNull(),
  push: boolean().notNull(),
});

/** A member's own choice for one row of the matrix. Without one, the community default (then the built-in one) applies. */
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    scope: notificationPrefScope().notNull(),
    key: text().notNull(),
    ...channels(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.actorId, t.scope, t.key] }), index().on(t.scope, t.key)],
);

/** Defaults an admin set for members who have not chosen (new members, and anyone reset to defaults). */
export const notificationDefaults = pgTable(
  "notification_defaults",
  {
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    scope: notificationPrefScope().notNull(),
    key: text().notNull(),
    ...channels(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.communityId, t.scope, t.key] })],
);

/** Switches that apply across the matrix. System notifications ignore them (except push under `allOff`). */
export const notificationSettings = pgTable("notification_settings", {
  actorId: uuid().primaryKey().references(() => actors.id, { onDelete: "cascade" }),
  /** "Turn everything off": nothing optional on any channel. */
  allOff: boolean().notNull().default(false),
  /** Set by the one-click unsubscribe link (or the member): no optional email at all. */
  emailUnsubscribed: boolean().notNull().default(false),
  dailySummary: boolean().notNull().default(true),
  weeklyDigest: boolean().notNull().default(true),
  updatedAt: updatedAt(),
});

/** Expo push tokens of a member's devices, registered by the mobile app after sign-in. */
export const pushTokens = pgTable(
  "push_tokens",
  {
    token: text().primaryKey(),
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    platform: text().notNull(),
    createdAt: createdAt(),
    lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.actorId)],
);

/**
 * Expo push tickets waiting for their receipt (Expo keeps receipts for 24 hours): the worker reads them after 15
 * minutes and forgets devices Apple or Google report as no longer registered.
 */
export const pushTickets = pgTable(
  "push_tickets",
  {
    id: text().primaryKey(),
    token: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.createdAt)],
);

/** One row per member per period: the daily summary and weekly digest go out (or are skipped, with why) once. */
export const digestDeliveries = pgTable(
  "digest_deliveries",
  {
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    kind: digestKind().notNull(),
    /** `2026-10-13` (daily, UTC) or `2026-W42` (ISO week). */
    period: text().notNull(),
    status: digestStatus().notNull(),
    reason: text(),
    data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.actorId, t.kind, t.period] })],
);
