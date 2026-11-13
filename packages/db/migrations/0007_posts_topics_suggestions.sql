CREATE TYPE "public"."comment_sort" AS ENUM('latest', 'oldest');--> statement-breakpoint
CREATE TYPE "public"."post_sort" AS ENUM('latest', 'oldest', 'popular', 'likes', 'activity', 'alphabetical', 'top_7d', 'top_30d');--> statement-breakpoint
CREATE TYPE "public"."post_suggestion_kind" AS ENUM('topics', 'title');--> statement-breakpoint
CREATE TYPE "public"."suggestion_status" AS ENUM('pending', 'accepted', 'dismissed');--> statement-breakpoint
CREATE TABLE "post_suggestions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"post_id" uuid NOT NULL,
	"kind" "post_suggestion_kind" NOT NULL,
	"value" jsonb NOT NULL,
	"reason" text,
	"status" "suggestion_status" DEFAULT 'pending' NOT NULL,
	"suggested_by_id" uuid NOT NULL,
	"via_agent_id" uuid,
	"reviewed_by_id" uuid,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "post_topics" (
	"post_id" uuid NOT NULL,
	"topic_id" uuid NOT NULL,
	CONSTRAINT "post_topics_post_id_topic_id_pk" PRIMARY KEY("post_id","topic_id")
);
--> statement-breakpoint
CREATE TABLE "topics" (
	"id" uuid PRIMARY KEY NOT NULL,
	"space_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"admin_only" boolean DEFAULT false NOT NULL,
	"default_sort" "post_sort",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "members_can_post" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "allow_titles" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "allow_cover" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "exclude_from_feed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "members_can_choose_sort" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "default_sort" "post_sort" DEFAULT 'latest' NOT NULL;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "default_comment_sort" "comment_sort" DEFAULT 'oldest' NOT NULL;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "topic_required" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "last_activity_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "featured_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "comments_hidden" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "likes_hidden" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "author_hidden" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "exclude_from_feed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "post_suggestions" ADD CONSTRAINT "post_suggestions_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_suggestions" ADD CONSTRAINT "post_suggestions_suggested_by_id_actors_id_fk" FOREIGN KEY ("suggested_by_id") REFERENCES "public"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_suggestions" ADD CONSTRAINT "post_suggestions_via_agent_id_actors_id_fk" FOREIGN KEY ("via_agent_id") REFERENCES "public"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_suggestions" ADD CONSTRAINT "post_suggestions_reviewed_by_id_actors_id_fk" FOREIGN KEY ("reviewed_by_id") REFERENCES "public"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_topics" ADD CONSTRAINT "post_topics_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_topics" ADD CONSTRAINT "post_topics_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "topics" ADD CONSTRAINT "topics_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "post_suggestions_status_created_at_index" ON "post_suggestions" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "post_suggestions_post_id_index" ON "post_suggestions" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "post_topics_topic_id_index" ON "post_topics" USING btree ("topic_id");--> statement-breakpoint
CREATE UNIQUE INDEX "topics_space_id_name_index" ON "topics" USING btree ("space_id","name");--> statement-breakpoint
CREATE INDEX "posts_status_published_at_index" ON "posts" USING btree ("status","published_at");--> statement-breakpoint
UPDATE "posts" SET "last_activity_at" = GREATEST(coalesce("published_at", "created_at"), coalesce((SELECT max("created_at") FROM "comments" c WHERE c."post_id" = "posts"."id" AND c."deleted_at" IS NULL), "created_at"));
