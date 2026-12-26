CREATE TYPE "public"."video_provider" AS ENUM('stream', 'storage');--> statement-breakpoint
CREATE TYPE "public"."video_status" AS ENUM('uploading', 'processing', 'ready', 'error');--> statement-breakpoint
CREATE TABLE "videos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"space_id" uuid NOT NULL,
	"owner_id" uuid,
	"provider" "video_provider" NOT NULL,
	"provider_ref" text DEFAULT '' NOT NULL,
	"status" "video_status" DEFAULT 'uploading' NOT NULL,
	"filename" text DEFAULT '' NOT NULL,
	"content_type" text DEFAULT 'video/mp4' NOT NULL,
	"size" bigint,
	"duration_seconds" integer,
	"thumbnail_url" text,
	"error" text,
	"source_url" text,
	"ready_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "videos_duration_seconds" CHECK ("videos"."duration_seconds" is null or "videos"."duration_seconds" between 0 and 100000)
);
--> statement-breakpoint
ALTER TABLE "videos" ADD CONSTRAINT "videos_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "videos" ADD CONSTRAINT "videos_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "videos" ADD CONSTRAINT "videos_owner_id_actors_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "videos_space_id_index" ON "videos" USING btree ("space_id");--> statement-breakpoint
CREATE INDEX "videos_status_index" ON "videos" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "videos_source_url_idx" ON "videos" USING btree ("community_id","space_id","source_url") WHERE "videos"."source_url" is not null;