import { sql } from "drizzle-orm";
import { check, index, pgEnum, pgTable, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id } from "./_shared";
import { actors } from "./community";
import { comments, posts } from "./content";
import { courseLessons } from "./courses";
import { events } from "./events";

export const savedItemKind = pgEnum("saved_item_kind", ["post", "comment", "event", "lesson"]);

export const savedItems = pgTable(
  "saved_items",
  {
    id: id(),
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    kind: savedItemKind().notNull(),
    postId: uuid().references(() => posts.id, { onDelete: "cascade" }),
    commentId: uuid().references(() => comments.id, { onDelete: "cascade" }),
    eventId: uuid().references(() => events.postId, { onDelete: "cascade" }),
    lessonId: uuid().references(() => courseLessons.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("saved_items_actor_post").on(t.actorId, t.postId).where(sql`${t.postId} is not null`),
    uniqueIndex("saved_items_actor_comment").on(t.actorId, t.commentId).where(sql`${t.commentId} is not null`),
    uniqueIndex("saved_items_actor_event").on(t.actorId, t.eventId).where(sql`${t.eventId} is not null`),
    uniqueIndex("saved_items_actor_lesson").on(t.actorId, t.lessonId).where(sql`${t.lessonId} is not null`),
    index("saved_items_actor_recent").on(t.actorId, t.createdAt.desc(), t.id.desc()),
    check(
      "saved_items_one_subject",
      sql`num_nonnulls(${t.postId}, ${t.commentId}, ${t.eventId}, ${t.lessonId}) = 1
        and (${t.kind} = 'post') = (${t.postId} is not null)
        and (${t.kind} = 'comment') = (${t.commentId} is not null)
        and (${t.kind} = 'event') = (${t.eventId} is not null)
        and (${t.kind} = 'lesson') = (${t.lessonId} is not null)`,
    ),
  ],
);
