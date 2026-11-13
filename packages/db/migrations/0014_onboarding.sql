CREATE TABLE "member_onboarding" (
	"actor_id" uuid PRIMARY KEY NOT NULL,
	"welcome_seen_at" timestamp with time zone,
	"checklist_dismissed_at" timestamp with time zone,
	"done_item_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"first_post_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sidebar_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"label" text NOT NULL,
	"url" text NOT NULL,
	"emoji" text,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "intro_video_url" text;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "rules" jsonb;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "rules_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "welcome_dm" jsonb;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "checklist_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "checklist" jsonb;--> statement-breakpoint
ALTER TABLE "chat_participants" ADD COLUMN "pinned_until_read" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "member_onboarding" ADD CONSTRAINT "member_onboarding_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sidebar_links" ADD CONSTRAINT "sidebar_links_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sidebar_links_community_id_position_index" ON "sidebar_links" USING btree ("community_id","position");