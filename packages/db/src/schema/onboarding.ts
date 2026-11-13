import { index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { createdAt, id } from "./_shared";
import { actors, communities } from "./community";

/** A member's progress through the first days: the welcome page, the Get Started checklist, the first-post moment. */
export const memberOnboarding = pgTable("member_onboarding", {
  actorId: uuid()
    .primaryKey()
    .references(() => actors.id, { onDelete: "cascade" }),
  /** Saw the "first minute" welcome page (shown once). */
  welcomeSeenAt: timestamp({ withTimezone: true }),
  /** Closed the checklist before finishing it. */
  checklistDismissedAt: timestamp({ withTimezone: true }),
  /** Custom checklist steps the member ticked. */
  doneItemIds: jsonb().$type<string[]>().notNull().default([]),
  /** Saw the "your first post is out" moment. */
  firstPostSeenAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
});

/** Admin-defined links in the sidebar (resources, the intro video, an external site). */
export const sidebarLinks = pgTable(
  "sidebar_links",
  {
    id: id(),
    communityId: uuid()
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    label: text().notNull(),
    url: text().notNull(),
    emoji: text(),
    position: integer().notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.communityId, t.position)],
);
