import { sql } from "drizzle-orm";
import { bigint, boolean, index, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { schema as core } from "@terminus/db";

// Module tables own Stripe state; core rows are referenced, never extended.
export const paywallStripeConfig = pgTable("paywall_stripe_config", {
  communityId: uuid().primaryKey().references(() => core.communities.id, { onDelete: "cascade" }),
  /** Environment variable names only, never credentials. */
  stripeKeyEnv: text().notNull(),
  webhookSecretEnv: text().notNull(),
  lastBackfillAt: timestamp({ withTimezone: true }),
});

export const paywallStripeMappings = pgTable(
  "paywall_stripe_mappings",
  {
    communityId: uuid().notNull().references(() => core.communities.id, { onDelete: "cascade" }),
    priceId: text().notNull(),
    accessGroupId: uuid().notNull().references(() => core.accessGroups.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.communityId, t.priceId, t.accessGroupId] }), index().on(t.accessGroupId)],
);

export const paywallStripeSubscriptions = pgTable(
  "paywall_stripe_subscriptions",
  {
    communityId: uuid().notNull().references(() => core.communities.id, { onDelete: "cascade" }),
    subscriptionId: text().notNull(),
    customerId: text().notNull(),
    email: text(),
    actorId: uuid().references(() => core.actors.id, { onDelete: "set null" }),
    status: text().notNull(),
    priceIds: jsonb().$type<string[]>().notNull().default([]),
    currentPeriodEnd: bigint({ mode: "number" }),
    /** Stripe event time in seconds; backfills use their scan start as a conservative fence. */
    lastEventCreated: bigint({ mode: "number" }).notNull().default(0),
    canceled: boolean().notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.communityId, t.subscriptionId] }), index().on(t.communityId, t.actorId)],
);

export const paywallStripeIssues = pgTable(
  "paywall_stripe_issues",
  {
    id: uuid().primaryKey().$defaultFn(() => Bun.randomUUIDv7()),
    communityId: uuid().notNull().references(() => core.communities.id, { onDelete: "cascade" }),
    subscriptionId: text().notNull(),
    kind: text().$type<"unmatched_email" | "ambiguous_email" | "unknown_price">().notNull(),
    email: text(),
    priceId: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index().on(t.communityId, t.resolvedAt),
    uniqueIndex("paywall_stripe_issues_one_open").on(
      t.communityId, t.subscriptionId, t.kind, sql`coalesce(${t.email}, '')`, sql`coalesce(${t.priceId}, '')`,
    ).where(sql`${t.resolvedAt} is null`),
  ],
);
