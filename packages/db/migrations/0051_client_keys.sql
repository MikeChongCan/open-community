-- Behind a long transaction (a backup), waiting for the table lock would hold up every request after it: give up, run again.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "client_key" uuid;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "client_key" uuid;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD COLUMN "client_key" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "comments_author_client_key" ON "comments" USING btree ("author_id","client_key") WHERE "comments"."client_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "posts_author_client_key" ON "posts" USING btree ("author_id","client_key") WHERE "posts"."client_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_messages_author_client_key" ON "chat_messages" USING btree ("author_id","client_key") WHERE "chat_messages"."client_key" is not null;