ALTER TABLE "communities" ADD COLUMN "sidebar_joined_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "space_groups" ADD COLUMN "hide_from_non_members" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "hidden_from_sidebar" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "accepts_join_requests" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "deleted_at" timestamp with time zone;