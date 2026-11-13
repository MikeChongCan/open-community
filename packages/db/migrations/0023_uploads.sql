CREATE TYPE "public"."upload_purpose" AS ENUM('avatar', 'community_logo', 'post_cover', 'post_image', 'post_attachment', 'chat_attachment', 'assignment_submission');--> statement-breakpoint
CREATE TYPE "public"."upload_status" AS ENUM('pending', 'ready');--> statement-breakpoint
CREATE TABLE "uploads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"key" text NOT NULL,
	"purpose" "upload_purpose" NOT NULL,
	"content_type" text NOT NULL,
	"size" bigint NOT NULL,
	"filename" text NOT NULL,
	"status" "upload_status" DEFAULT 'pending' NOT NULL,
	"public" boolean DEFAULT false NOT NULL,
	"space_id" uuid,
	"room_id" uuid,
	"submission_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "uploads_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_owner_id_actors_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "uploads_owner_id_created_at_index" ON "uploads" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE INDEX "uploads_status_created_at_index" ON "uploads" USING btree ("status","created_at");