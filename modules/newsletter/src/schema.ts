import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { schema as core } from "@terminus/db";
import { BROADCAST_STATUSES, RECIPIENT_STATUSES, SUBSCRIBER_SOURCES, SUBSCRIBER_STATUSES, type Audience } from "./contract";

// Module tables are prefixed with the module id and only reference core rows by foreign key.

export const subscriberStatus = pgEnum("newsletter_subscriber_status", SUBSCRIBER_STATUSES);
export const subscriberSource = pgEnum("newsletter_subscriber_source", SUBSCRIBER_SOURCES);
export const broadcastStatus = pgEnum("newsletter_broadcast_status", BROADCAST_STATUSES);
export const recipientStatus = pgEnum("newsletter_recipient_status", RECIPIENT_STATUSES);

const at = () => timestamp({ withTimezone: true });

/** One address on a community's list. The email is stored trimmed and lowercased. */
export const newsletterSubscribers = pgTable(
  "newsletter_subscribers",
  {
    id: uuid().primaryKey().defaultRandom(),
    communityId: uuid().notNull().references(() => core.communities.id, { onDelete: "cascade" }),
    email: text().notNull(),
    actorId: uuid().references(() => core.actors.id, { onDelete: "set null" }),
    status: subscriberStatus().notNull(),
    source: subscriberSource().notNull(),
    /** The visitor's sign-up on the public form (pending until confirmed). */
    requestedAt: at(),
    requestIp: text(),
    /** Consent: when and from where the address confirmed (double opt-in), or when a member, buyer or admin import added it. */
    confirmedAt: at(),
    confirmIp: text(),
    unsubscribedAt: at(),
    /** A confirmation email is owed when this is later than `confirmationSentAt` (the worker sends it). */
    confirmationRequestedAt: at(),
    confirmationSentAt: at(),
    /** Refused sends of the owed confirmation, and when the next try may run. */
    confirmationAttempts: integer().notNull().default(0),
    confirmationRetryAt: at(),
    /** In every confirmation link; a new one when an unsubscribed address asks again, so links sent before the opt-out stop working. */
    confirmNonce: uuid().notNull().defaultRandom(),
    createdAt: at().notNull().defaultNow(),
    updatedAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex().on(t.communityId, t.email),
    index().on(t.communityId, t.status),
    index().on(t.actorId),
    index("newsletter_subscribers_confirmation_owed_idx").on(t.confirmationRequestedAt).where(sql`${t.confirmationRequestedAt} is not null`),
  ],
);

/**
 * An admin erased this address: its row and history are gone, only a one-way fingerprint (sha256 of community id and
 * normalized email) stays so automatic additions skip it until the person confirms a public sign-up again.
 */
export const newsletterErased = pgTable(
  "newsletter_erased",
  {
    communityId: uuid().notNull().references(() => core.communities.id, { onDelete: "cascade" }),
    fingerprint: text().notNull(),
    erasedAt: at().notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.communityId, t.fingerprint] })],
);

/** Purchases heard from `purchase.completed` (refunds from `purchase.refunded`): the "buyers" audiences. */
export const newsletterPurchases = pgTable(
  "newsletter_purchases",
  {
    orderId: text().primaryKey(),
    communityId: uuid().notNull().references(() => core.communities.id, { onDelete: "cascade" }),
    actorId: uuid().references(() => core.actors.id, { onDelete: "set null" }),
    email: text(),
    subjectType: text().$type<"course" | "group">().notNull(),
    subjectId: uuid().notNull(),
    purchasedAt: at().notNull().defaultNow(),
    refundedAt: at(),
  },
  (t) => [index().on(t.communityId, t.subjectType, t.subjectId)],
);

/** Per community: the CAN-SPAM postal address in every footer and the send rate. */
export const newsletterSettings = pgTable("newsletter_settings", {
  communityId: uuid().primaryKey().references(() => core.communities.id, { onDelete: "cascade" }),
  postalAddress: text().notNull().default(""),
  sendRatePerMinute: integer().notNull().default(120),
  updatedAt: at().notNull().defaultNow(),
});

export const newsletterBroadcasts = pgTable(
  "newsletter_broadcasts",
  {
    id: uuid().primaryKey().defaultRandom(),
    communityId: uuid().notNull().references(() => core.communities.id, { onDelete: "cascade" }),
    createdBy: uuid().references(() => core.actors.id, { onDelete: "set null" }),
    subject: text().notNull(),
    body: text().notNull(),
    audience: jsonb().$type<Audience>().notNull(),
    status: broadcastStatus().notNull().default("draft"),
    scheduledAt: at(),
    /** The footer's postal address when sending started; every message uses it, whatever the settings say later. */
    postalAddress: text(),
    /** Recipients were snapshotted from the audience at this moment; sending works through them. */
    startedAt: at(),
    finishedAt: at(),
    createdAt: at().notNull().defaultNow(),
    updatedAt: at().notNull().defaultNow(),
  },
  (t) => [index().on(t.communityId, t.createdAt), index().on(t.status, t.scheduledAt)],
);

/**
 * One row per broadcast and subscriber, written when sending starts. A row is claimed (`sending`) before its email goes
 * out and settled after, so a crash between the two leaves it `sending`: it is then marked failed, never sent twice.
 */
export const newsletterBroadcastRecipients = pgTable(
  "newsletter_broadcast_recipients",
  {
    broadcastId: uuid().notNull().references(() => newsletterBroadcasts.id, { onDelete: "cascade" }),
    subscriberId: uuid().notNull().references(() => newsletterSubscribers.id, { onDelete: "cascade" }),
    email: text().notNull(),
    status: recipientStatus().notNull().default("queued"),
    attempts: integer().notNull().default(0),
    claimedAt: at(),
    sentAt: at(),
    error: text(),
  },
  (t) => [primaryKey({ columns: [t.broadcastId, t.subscriberId] }), index().on(t.broadcastId, t.status), index().on(t.status, t.sentAt)],
);

/** Public sign-up attempts per client, for the rate limit (pruned by the worker). */
export const newsletterSignupAttempts = pgTable(
  "newsletter_signup_attempts",
  {
    id: uuid().primaryKey().defaultRandom(),
    clientHash: text().notNull(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [index().on(t.clientHash, t.createdAt)],
);
