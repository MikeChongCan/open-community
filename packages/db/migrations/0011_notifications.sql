CREATE TYPE "public"."digest_kind" AS ENUM('daily', 'weekly');--> statement-breakpoint
CREATE TYPE "public"."digest_status" AS ENUM('sent', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."notification_pref_scope" AS ENUM('category', 'space');--> statement-breakpoint
CREATE TABLE "post_follows" (
	"actor_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_follows_actor_id_post_id_pk" PRIMARY KEY("actor_id","post_id")
);
--> statement-breakpoint
CREATE TABLE "digest_deliveries" (
	"actor_id" uuid NOT NULL,
	"kind" "digest_kind" NOT NULL,
	"period" text NOT NULL,
	"status" "digest_status" NOT NULL,
	"reason" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "digest_deliveries_actor_id_kind_period_pk" PRIMARY KEY("actor_id","kind","period")
);
--> statement-breakpoint
CREATE TABLE "notification_defaults" (
	"community_id" uuid NOT NULL,
	"scope" "notification_pref_scope" NOT NULL,
	"key" text NOT NULL,
	"in_app" boolean NOT NULL,
	"email" boolean NOT NULL,
	"push" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_defaults_community_id_scope_key_pk" PRIMARY KEY("community_id","scope","key")
);
--> statement-breakpoint
CREATE TABLE "notification_preferences" (
	"actor_id" uuid NOT NULL,
	"scope" "notification_pref_scope" NOT NULL,
	"key" text NOT NULL,
	"in_app" boolean NOT NULL,
	"email" boolean NOT NULL,
	"push" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_preferences_actor_id_scope_key_pk" PRIMARY KEY("actor_id","scope","key")
);
--> statement-breakpoint
CREATE TABLE "notification_settings" (
	"actor_id" uuid PRIMARY KEY NOT NULL,
	"all_off" boolean DEFAULT false NOT NULL,
	"email_unsubscribed" boolean DEFAULT false NOT NULL,
	"daily_summary" boolean DEFAULT true NOT NULL,
	"weekly_digest" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_tokens" (
	"token" text PRIMARY KEY NOT NULL,
	"actor_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "category" text DEFAULT 'activity' NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "space_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "in_app" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "email" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "push" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "emailed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "pushed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "post_follows" ADD CONSTRAINT "post_follows_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_follows" ADD CONSTRAINT "post_follows_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "digest_deliveries" ADD CONSTRAINT "digest_deliveries_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_defaults" ADD CONSTRAINT "notification_defaults_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_tokens" ADD CONSTRAINT "push_tokens_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "post_follows_post_id_index" ON "post_follows" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "notification_preferences_scope_key_index" ON "notification_preferences" USING btree ("scope","key");--> statement-breakpoint
CREATE INDEX "push_tokens_actor_id_index" ON "push_tokens" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "notifications_recipient_id_category_id_index" ON "notifications" USING btree ("recipient_id","category","id");--> statement-breakpoint
-- Existing notifications get their category from the type registry.
UPDATE "notifications" SET "category" = 'mentions' WHERE "type" IN ('post.mentioned', 'comment.mentioned', 'message.mentioned', 'message.group_mentioned');--> statement-breakpoint
UPDATE "notifications" SET "category" = 'messages' WHERE "type" IN ('message.dm', 'message.group', 'message.replied');--> statement-breakpoint
UPDATE "notifications" SET "category" = 'new_posts' WHERE "type" IN ('post.published');--> statement-breakpoint
UPDATE "notifications" SET "category" = 'following' WHERE "type" IN ('post.followed_commented');--> statement-breakpoint
UPDATE "notifications" SET "category" = 'moderation' WHERE "type" IN ('join.requested', 'space.join_requested', 'report.created', 'review.pending', 'moderation.suggested');--> statement-breakpoint
UPDATE "notifications" SET "category" = 'system' WHERE "type" IN ('join.approved', 'join.rejected', 'space.join_approved', 'space.join_rejected', 'space.added', 'access.granted', 'access.revoked', 'review.approved', 'review.rejected', 'moderation.warned', 'post.authorChanged', 'event.confirmed', 'payment.succeeded', 'payment.failed');
