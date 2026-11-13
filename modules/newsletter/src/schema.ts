import { pgTable, primaryKey, timestamp, uuid } from "drizzle-orm/pg-core";
import { schema as core } from "@terminus/db";

// Module tables are prefixed with the module id and only reference core rows by foreign key.

export const newsletterSubscriptions = pgTable("newsletter_subscriptions", {
  actorId: uuid().primaryKey().references(() => core.actors.id, { onDelete: "cascade" }),
  communityId: uuid().notNull().references(() => core.communities.id, { onDelete: "cascade" }),
  subscribedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/** Posts queued for the next digest issue, filled from `posts.create` domain events. */
export const newsletterDigestItems = pgTable(
  "newsletter_digest_items",
  {
    communityId: uuid().notNull().references(() => core.communities.id, { onDelete: "cascade" }),
    postId: uuid().notNull().references(() => core.posts.id, { onDelete: "cascade" }),
    queuedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp({ withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.communityId, t.postId] })],
);
