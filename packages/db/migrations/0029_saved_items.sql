CREATE TYPE "public"."saved_item_kind" AS ENUM('post', 'comment', 'event', 'lesson');--> statement-breakpoint
CREATE TABLE "saved_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"actor_id" uuid NOT NULL,
	"kind" "saved_item_kind" NOT NULL,
	"post_id" uuid,
	"comment_id" uuid,
	"event_id" uuid,
	"lesson_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "saved_items_one_subject" CHECK (num_nonnulls("saved_items"."post_id", "saved_items"."comment_id", "saved_items"."event_id", "saved_items"."lesson_id") = 1
        and ("saved_items"."kind" = 'post') = ("saved_items"."post_id" is not null)
        and ("saved_items"."kind" = 'comment') = ("saved_items"."comment_id" is not null)
        and ("saved_items"."kind" = 'event') = ("saved_items"."event_id" is not null)
        and ("saved_items"."kind" = 'lesson') = ("saved_items"."lesson_id" is not null))
);
--> statement-breakpoint
INSERT INTO "saved_items" ("id", "actor_id", "kind", "post_id", "event_id", "created_at")
SELECT gen_random_uuid(), b."actor_id",
	CASE WHEN e."post_id" IS NULL THEN 'post'::"saved_item_kind" ELSE 'event'::"saved_item_kind" END,
	CASE WHEN e."post_id" IS NULL THEN b."post_id" END,
	e."post_id",
	b."created_at"
FROM "bookmarks" b LEFT JOIN "events" e ON e."post_id" = b."post_id";--> statement-breakpoint
DROP TABLE "bookmarks" CASCADE;--> statement-breakpoint
ALTER TABLE "saved_items" ADD CONSTRAINT "saved_items_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_items" ADD CONSTRAINT "saved_items_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_items" ADD CONSTRAINT "saved_items_comment_id_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_items" ADD CONSTRAINT "saved_items_event_id_events_post_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("post_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_items" ADD CONSTRAINT "saved_items_lesson_id_course_lessons_id_fk" FOREIGN KEY ("lesson_id") REFERENCES "public"."course_lessons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_items_actor_post" ON "saved_items" USING btree ("actor_id","post_id") WHERE "saved_items"."post_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_items_actor_comment" ON "saved_items" USING btree ("actor_id","comment_id") WHERE "saved_items"."comment_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_items_actor_event" ON "saved_items" USING btree ("actor_id","event_id") WHERE "saved_items"."event_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_items_actor_lesson" ON "saved_items" USING btree ("actor_id","lesson_id") WHERE "saved_items"."lesson_id" is not null;--> statement-breakpoint
CREATE INDEX "saved_items_actor_recent" ON "saved_items" USING btree ("actor_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);