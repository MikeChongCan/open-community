ALTER TYPE "public"."saved_item_kind" ADD VALUE 'message';--> statement-breakpoint
CREATE TABLE "chat_thread_follows" (
	"root_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"following" boolean DEFAULT true NOT NULL,
	"last_read_message_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_thread_follows_root_id_actor_id_pk" PRIMARY KEY("root_id","actor_id")
);
--> statement-breakpoint
ALTER TABLE "saved_items" DROP CONSTRAINT "saved_items_one_subject";--> statement-breakpoint
ALTER TABLE "saved_items" ADD COLUMN "message_id" uuid;--> statement-breakpoint
ALTER TABLE "chat_thread_follows" ADD CONSTRAINT "chat_thread_follows_root_id_chat_messages_id_fk" FOREIGN KEY ("root_id") REFERENCES "public"."chat_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_thread_follows" ADD CONSTRAINT "chat_thread_follows_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_thread_follows_actor_id_following_index" ON "chat_thread_follows" USING btree ("actor_id","following");--> statement-breakpoint
ALTER TABLE "saved_items" ADD CONSTRAINT "saved_items_message_id_chat_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."chat_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_items_actor_message" ON "saved_items" USING btree ("actor_id","message_id") WHERE "saved_items"."message_id" is not null;--> statement-breakpoint
ALTER TABLE "saved_items" ADD CONSTRAINT "saved_items_one_subject" CHECK (num_nonnulls("saved_items"."post_id", "saved_items"."comment_id", "saved_items"."event_id", "saved_items"."lesson_id", "saved_items"."message_id") = 1
        and ("saved_items"."kind"::text = 'post') = ("saved_items"."post_id" is not null)
        and ("saved_items"."kind"::text = 'comment') = ("saved_items"."comment_id" is not null)
        and ("saved_items"."kind"::text = 'event') = ("saved_items"."event_id" is not null)
        and ("saved_items"."kind"::text = 'lesson') = ("saved_items"."lesson_id" is not null)
        and ("saved_items"."kind"::text = 'message') = ("saved_items"."message_id" is not null));--> statement-breakpoint
-- Existing threads: their starters and repliers follow them, read up to the latest reply (no unread flood on release).
INSERT INTO "chat_thread_follows" ("root_id", "actor_id", "last_read_message_id")
SELECT p."root_id", p."actor_id",
	(SELECT r."id" FROM "chat_messages" r WHERE r."parent_id" = p."root_id" ORDER BY r."id" DESC LIMIT 1)
FROM (
	SELECT r."parent_id" AS "root_id", r."author_id" AS "actor_id" FROM "chat_messages" r WHERE r."parent_id" IS NOT NULL AND r."deleted_at" IS NULL
	UNION
	SELECT m."id", m."author_id" FROM "chat_messages" m
	WHERE m."parent_id" IS NULL AND EXISTS (SELECT 1 FROM "chat_messages" r WHERE r."parent_id" = m."id" AND r."deleted_at" IS NULL)
) p
ON CONFLICT DO NOTHING;
