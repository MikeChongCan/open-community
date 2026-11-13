CREATE TYPE "public"."join_policy" AS ENUM('open', 'approval', 'invite');--> statement-breakpoint
CREATE TYPE "public"."space_member_source" AS ENUM('manual', 'access_group', 'import');--> statement-breakpoint
CREATE TYPE "public"."access_grant_source" AS ENUM('manual', 'default', 'invite', 'import', 'paywall');--> statement-breakpoint
CREATE TYPE "public"."join_question_kind" AS ENUM('text', 'choice', 'email');--> statement-breakpoint
CREATE TYPE "public"."join_request_status" AS ENUM('pending', 'approved', 'rejected');--> statement-breakpoint
ALTER TYPE "public"."actor_status" ADD VALUE 'pending' BEFORE 'banned';--> statement-breakpoint
CREATE TABLE "access_group_members" (
	"access_group_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"source" "access_grant_source" DEFAULT 'manual' NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_group_members_access_group_id_actor_id_pk" PRIMARY KEY("access_group_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "access_group_spaces" (
	"id" uuid PRIMARY KEY NOT NULL,
	"access_group_id" uuid NOT NULL,
	"space_id" uuid,
	"space_group_id" uuid,
	CONSTRAINT "access_group_spaces_one_target" CHECK (num_nonnulls("access_group_spaces"."space_id", "access_group_spaces"."space_group_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "access_groups" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "join_questions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"kind" "join_question_kind" DEFAULT 'text' NOT NULL,
	"prompt" text NOT NULL,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"required" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "join_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"status" "join_request_status" DEFAULT 'pending' NOT NULL,
	"answers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"suggestion" jsonb,
	"reviewed_by_id" uuid,
	"review_note" text,
	"reviewed_at" timestamp with time zone,
	"reapply_after" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "join_policy" "join_policy" DEFAULT 'open' NOT NULL;--> statement-breakpoint
ALTER TABLE "space_members" ADD COLUMN "source" "space_member_source" DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "access_group_members" ADD CONSTRAINT "access_group_members_access_group_id_access_groups_id_fk" FOREIGN KEY ("access_group_id") REFERENCES "public"."access_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_group_members" ADD CONSTRAINT "access_group_members_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_group_spaces" ADD CONSTRAINT "access_group_spaces_access_group_id_access_groups_id_fk" FOREIGN KEY ("access_group_id") REFERENCES "public"."access_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_group_spaces" ADD CONSTRAINT "access_group_spaces_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_group_spaces" ADD CONSTRAINT "access_group_spaces_space_group_id_space_groups_id_fk" FOREIGN KEY ("space_group_id") REFERENCES "public"."space_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_groups" ADD CONSTRAINT "access_groups_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "join_questions" ADD CONSTRAINT "join_questions_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "join_requests" ADD CONSTRAINT "join_requests_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "join_requests" ADD CONSTRAINT "join_requests_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "join_requests" ADD CONSTRAINT "join_requests_reviewed_by_id_actors_id_fk" FOREIGN KEY ("reviewed_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_group_members_actor_id_index" ON "access_group_members" USING btree ("actor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "access_group_spaces_access_group_id_space_id_index" ON "access_group_spaces" USING btree ("access_group_id","space_id");--> statement-breakpoint
CREATE UNIQUE INDEX "access_group_spaces_access_group_id_space_group_id_index" ON "access_group_spaces" USING btree ("access_group_id","space_group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "access_groups_community_id_name_index" ON "access_groups" USING btree ("community_id","name");--> statement-breakpoint
CREATE INDEX "join_requests_community_id_status_created_at_index" ON "join_requests" USING btree ("community_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "join_requests_one_pending" ON "join_requests" USING btree ("actor_id") WHERE "join_requests"."status" = 'pending';