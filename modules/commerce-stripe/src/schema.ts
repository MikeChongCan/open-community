import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { schema as core } from "@terminus/db";

// Module tables own every Stripe fact; core rows (communities, courses, actors) are referenced, never extended.

/**
 * One Stripe account per community (the deployment's own; no Stripe Connect). Only environment variable NAMES are
 * stored, never keys or signing secrets.
 */
export const commerceStripeConfig = pgTable("commerce_stripe_config", {
  communityId: uuid().primaryKey().references(() => core.communities.id, { onDelete: "cascade" }),
  stripeKeyEnv: text().notNull(),
  webhookSecretEnv: text().notNull(),
  /** Reserved for a hosted multi-tenant SaaS with Stripe Connect later; always null today. */
  stripeAccountId: text(),
  /** Stripe Tax on Checkout (`automatic_tax`). */
  automaticTax: boolean().notNull().default(false),
  /** Ask buyers for their billing address on Checkout. */
  collectBillingAddress: boolean().notNull().default(false),
  /** ISO 4217 (lowercase) new prices are made in: the deployment's currency. */
  currency: text().notNull().default("usd"),
  /** Days a past-due subscription keeps access while Stripe retries the payment. */
  pastDueGraceDays: integer().notNull().default(7),
  /** Last verified webhook delivery, for the admin status page. */
  lastWebhookAt: timestamp({ withTimezone: true }),
  lastWebhookType: text(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/** A course on sale: its Stripe Product and current Price (prices are immutable: a new price replaces and archives the old). */
export const commerceStripeProducts = pgTable(
  "commerce_stripe_products",
  {
    courseId: uuid().primaryKey().references(() => core.courses.spaceId, { onDelete: "cascade" }),
    communityId: uuid().notNull().references(() => core.communities.id, { onDelete: "cascade" }),
    stripeAccountId: text(),
    stripeProductId: text(),
    stripePriceId: text().notNull(),
    /** Minor units (cents). */
    amount: integer().notNull(),
    /** ISO 4217, lowercase. */
    currency: text().notNull(),
    allowPromotionCodes: boolean().notNull().default(false),
    /** Listed for sale. Off: nobody can start a checkout (existing buyers keep the course). */
    active: boolean().notNull().default(true),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.communityId)],
);

export const ORDER_STATUSES = ["pending", "paid", "partially_refunded", "refunded", "disputed", "failed", "expired", "needs_review"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * One Checkout Session = one order. Created `pending` when checkout starts; Stripe webhooks move it on. Orders are
 * financial records: deleting the course or the member keeps the order (with its name snapshot).
 */
export const commerceStripeOrders = pgTable(
  "commerce_stripe_orders",
  {
    id: uuid().primaryKey().$defaultFn(() => Bun.randomUUIDv7()),
    communityId: uuid().notNull().references(() => core.communities.id, { onDelete: "cascade" }),
    courseId: uuid().references(() => core.courses.spaceId, { onDelete: "set null" }),
    courseName: text().notNull(),
    /** What was bought: a course, or an access group (`courseName` then holds the group's name snapshot). */
    targetType: text().$type<"course" | "group">().notNull().default("course"),
    /** Set instead of `courseId` for group orders. */
    accessGroupId: uuid().references(() => core.accessGroups.id, { onDelete: "set null" }),
    /** The plan bought (group prices, course subscriptions); null for a course's one-time price. */
    planId: uuid(),
    /** Checkout mode: `payment` (one-time) or `subscription`. */
    mode: text().$type<"payment" | "subscription">().notNull().default("payment"),
    /** The subscription a `subscription` checkout created. */
    subscriptionId: text(),
    actorId: uuid().references(() => core.actors.id, { onDelete: "set null" }),
    /** Normalized buyer email (from the member, or Stripe's customer details for guests). */
    email: text(),
    stripeAccountId: text(),
    checkoutSessionId: text().notNull(),
    paymentIntentId: text(),
    stripePriceId: text(),
    amount: integer().notNull(),
    currency: text().notNull(),
    amountRefunded: integer().notNull().default(0),
    status: text().$type<OrderStatus>().notNull().default("pending"),
    /**
     * Why an order waits for a person: `banned` (the email belongs to a banned member), `course_missing`, `group_missing`,
     * `no_email`, `amount_mismatch`, `mode_mismatch` (paid in the other Stripe mode than the key's), `account_deleted`
     * (the buyer deleted their account before the payment completed).
     */
    reviewReason: text(),
    /** Started without signing in: the account is matched or created from the payment email. */
    guest: boolean().notNull().default(false),
    /** SHA-256 of the one-time secret in the guest's success URL; it signs them in once, shortly after paying. */
    claimHash: text(),
    claimedAt: timestamp({ withTimezone: true }),
    /** The buyer's account was created by this purchase (only then may the success page sign them in). */
    accountCreated: boolean().notNull().default(false),
    /** SHA-256 of the guest's address, for the checkout rate limit. */
    clientHash: text(),
    receiptUrl: text(),
    /** The sales page's language at checkout (the buyer's emails, and a new account's language). */
    locale: text(),
    livemode: boolean().notNull().default(false),
    lastEventId: text(),
    /** Stripe event time (seconds) of the last event applied. */
    lastEventCreated: bigint({ mode: "number" }).notNull().default(0),
    paidAt: timestamp({ withTimezone: true }),
    refundedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex().on(t.checkoutSessionId),
    index().on(t.paymentIntentId),
    index().on(t.communityId, t.createdAt),
    index().on(t.communityId, t.actorId),
    index().on(t.communityId, t.courseId),
    index().on(t.clientHash, t.createdAt),
    index().on(t.communityId, t.accessGroupId),
    index().on(t.subscriptionId),
  ],
);

/** Stripe events already applied, per community (Stripe delivers at least once). */
export const commerceStripeEvents = pgTable(
  "commerce_stripe_events",
  {
    communityId: uuid().notNull().references(() => core.communities.id, { onDelete: "cascade" }),
    eventId: text().notNull(),
    type: text().notNull(),
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.communityId, t.eventId] })],
);

export const GROUP_MODES = ["free", "subscription", "one_time"] as const;
export type GroupMode = (typeof GROUP_MODES)[number];

/**
 * An access group listed for members (and, with `publicSalesPage`, for visitors at /groups/<slug>): free to join,
 * sold as a subscription, or sold once. The group itself (name, description, spaces) stays the core's.
 */
export const commerceStripeGroups = pgTable(
  "commerce_stripe_groups",
  {
    accessGroupId: uuid().primaryKey().references(() => core.accessGroups.id, { onDelete: "cascade" }),
    communityId: uuid().notNull().references(() => core.communities.id, { onDelete: "cascade" }),
    mode: text().$type<GroupMode>().notNull().default("free"),
    /** Unique within the community. */
    slug: text().notNull(),
    /** Visitors who are not signed in may see the sales page (and buy as guests). */
    publicSalesPage: boolean().notNull().default(false),
    subtitle: text(),
    /** "What you get": one line each. */
    highlights: jsonb().$type<string[]>().notNull().default([]),
    /** Listed: members see it and can join or buy. Off: hidden, nobody new gets in (current members keep access). */
    active: boolean().notNull().default(true),
    allowPromotionCodes: boolean().notNull().default(false),
    stripeProductId: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex().on(t.communityId, t.slug)],
);

export const PLAN_INTERVALS = ["month", "year", "one_time"] as const;
export type PlanInterval = (typeof PLAN_INTERVALS)[number];

/**
 * A Stripe Price that gives access to one target: an access group, or a course (a course's one-time price stays in
 * `commerce_stripe_products`; plans add subscriptions). At most one active plan per target and interval; replaced plans
 * are archived (`active` off) and still grant to subscriptions on them. `adopted`: an existing Price from the Stripe
 * Dashboard (its existing subscriptions map to the target); never archived in Stripe by this module.
 */
export const commerceStripePlans = pgTable(
  "commerce_stripe_plans",
  {
    id: uuid().primaryKey().$defaultFn(() => Bun.randomUUIDv7()),
    communityId: uuid().notNull().references(() => core.communities.id, { onDelete: "cascade" }),
    accessGroupId: uuid().references(() => core.accessGroups.id, { onDelete: "cascade" }),
    courseId: uuid().references(() => core.courses.spaceId, { onDelete: "cascade" }),
    interval: text().$type<PlanInterval>().notNull(),
    stripeProductId: text(),
    stripePriceId: text().notNull(),
    /** Minor units. */
    amount: integer().notNull(),
    currency: text().notNull(),
    active: boolean().notNull().default(true),
    adopted: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex().on(t.communityId, t.stripePriceId),
    index().on(t.accessGroupId),
    index().on(t.courseId),
    uniqueIndex("commerce_stripe_plans_one_active_group").on(t.accessGroupId, t.interval).where(sql`${t.active} and ${t.accessGroupId} is not null`),
    uniqueIndex("commerce_stripe_plans_one_active_course").on(t.courseId, t.interval).where(sql`${t.active} and ${t.courseId} is not null`),
    check("commerce_stripe_plans_one_target", sql`num_nonnulls(${t.accessGroupId}, ${t.courseId}) = 1`),
  ],
);

/**
 * A member's Stripe Customer per mode (from a subscription checkout): the Customer Portal and later checkouts use the
 * one of the configured key's mode (a test Customer does not exist for a live key).
 */
export const commerceStripeCustomers = pgTable(
  "commerce_stripe_customers",
  {
    communityId: uuid().notNull().references(() => core.communities.id, { onDelete: "cascade" }),
    actorId: uuid().notNull().references(() => core.actors.id, { onDelete: "cascade" }),
    customerId: text().notNull(),
    livemode: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.communityId, t.actorId, t.livemode] }), uniqueIndex().on(t.communityId, t.customerId)],
);

/**
 * A Stripe subscription as last read from Stripe (every webhook re-reads it, so event order never matters). Access
 * follows `status`: active and trialing grant; past_due grants until `pastDueSince` + the grace days; anything else
 * (canceled, unpaid, incomplete, paused) does not. `actorId` null: no member matched yet (listed for admins).
 */
export const commerceStripeSubscriptions = pgTable(
  "commerce_stripe_subscriptions",
  {
    communityId: uuid().notNull().references(() => core.communities.id, { onDelete: "cascade" }),
    subscriptionId: text().notNull(),
    customerId: text().notNull(),
    actorId: uuid().references(() => core.actors.id, { onDelete: "set null" }),
    email: text(),
    status: text().notNull(),
    priceIds: jsonb().$type<string[]>().notNull().default([]),
    /** Seconds. */
    currentPeriodEnd: bigint({ mode: "number" }),
    cancelAtPeriodEnd: boolean().notNull().default(false),
    /** When this module first saw the subscription past due (cleared once it is paid). */
    pastDueSince: timestamp({ withTimezone: true }),
    canceledAt: timestamp({ withTimezone: true }),
    livemode: boolean().notNull().default(false),
    /** The checkout that created it, when it was ours. */
    checkoutSessionId: text(),
    /** Last time Stripe was read for it (webhook, sweep or import). */
    syncedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.communityId, t.subscriptionId] }), index().on(t.communityId, t.actorId), index().on(t.communityId, t.customerId), index().on(t.status, t.syncedAt)],
);

/**
 * One row per checkout about to call Stripe, keyed by who started it (a guest's address hash, a member's id): the rate
 * limit counts these, reserved under a lock before the Stripe call, so concurrent requests cannot all pass the check.
 */
export const commerceStripeCheckoutAttempts = pgTable(
  "commerce_stripe_checkout_attempts",
  {
    id: uuid().primaryKey().$defaultFn(() => Bun.randomUUIDv7()),
    key: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.key, t.createdAt)],
);
