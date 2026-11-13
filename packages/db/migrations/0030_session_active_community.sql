ALTER TABLE "sessions" ADD COLUMN "active_community_id" uuid;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_active_community_id_communities_id_fk" FOREIGN KEY ("active_community_id") REFERENCES "public"."communities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "actors_user_id_index" ON "actors" USING btree ("user_id");