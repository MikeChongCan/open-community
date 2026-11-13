CREATE TYPE "public"."course_run_admission" AS ENUM('open', 'application', 'invite');--> statement-breakpoint
CREATE TYPE "public"."course_run_form_kind" AS ENUM('goals', 'midpoint', 'final', 'survey');--> statement-breakpoint
CREATE TYPE "public"."course_run_member_source" AS ENUM('self', 'manual', 'application', 'seat', 'waitlist');--> statement-breakpoint
CREATE TYPE "public"."course_run_member_status" AS ENUM('applied', 'waitlisted', 'enrolled', 'rejected', 'removed', 'withdrawn');--> statement-breakpoint
CREATE TYPE "public"."course_run_suggestion_status" AS ENUM('suggested', 'kept', 'dismissed');--> statement-breakpoint
ALTER TYPE "public"."course_drip_from" ADD VALUE 'run_start';--> statement-breakpoint
ALTER TYPE "public"."course_enrollment_source" ADD VALUE 'run';--> statement-breakpoint
CREATE TABLE "course_run_events" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"week_id" uuid,
	"recap_message_id" uuid,
	"recap_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "course_run_members" (
	"run_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"role" "course_role" DEFAULT 'student' NOT NULL,
	"status" "course_run_member_status" NOT NULL,
	"source" "course_run_member_source" DEFAULT 'self' NOT NULL,
	"answers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"suggestion" jsonb,
	"review_note" text,
	"decided_by_id" uuid,
	"decided_at" timestamp with time zone,
	"enrolled_at" timestamp with time zone,
	"status_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "course_run_members_run_id_actor_id_pk" PRIMARY KEY("run_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "course_run_responses" (
	"run_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"kind" "course_run_form_kind" NOT NULL,
	"answers" jsonb NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "course_run_responses_run_id_actor_id_kind_pk" PRIMARY KEY("run_id","actor_id","kind")
);
--> statement-breakpoint
CREATE TABLE "course_run_suggestions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" text DEFAULT 'reflection_summary' NOT NULL,
	"body" text NOT NULL,
	"suggested_by_id" uuid NOT NULL,
	"status" "course_run_suggestion_status" DEFAULT 'suggested' NOT NULL,
	"decided_by_id" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "course_run_weeks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" text,
	"description" text,
	"section_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "course_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"course_id" uuid NOT NULL,
	"title" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"timezone" text NOT NULL,
	"space_id" uuid,
	"event_space_id" uuid,
	"admission" "course_run_admission" DEFAULT 'open' NOT NULL,
	"capacity" integer,
	"enrollment_open" boolean DEFAULT true NOT NULL,
	"application_questions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"forms" jsonb,
	"refund_policy" text,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "course_runs_ends_after_start" CHECK ("course_runs"."ends_at" > "course_runs"."starts_at")
);
--> statement-breakpoint
ALTER TABLE "course_enrollments" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "recording_url" text;--> statement-breakpoint
ALTER TABLE "course_run_events" ADD CONSTRAINT "course_run_events_event_id_events_post_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("post_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_run_events" ADD CONSTRAINT "course_run_events_run_id_course_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."course_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_run_events" ADD CONSTRAINT "course_run_events_week_id_course_run_weeks_id_fk" FOREIGN KEY ("week_id") REFERENCES "public"."course_run_weeks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_run_events" ADD CONSTRAINT "course_run_events_recap_message_id_chat_messages_id_fk" FOREIGN KEY ("recap_message_id") REFERENCES "public"."chat_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_run_events" ADD CONSTRAINT "course_run_events_recap_by_id_actors_id_fk" FOREIGN KEY ("recap_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_run_members" ADD CONSTRAINT "course_run_members_run_id_course_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."course_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_run_members" ADD CONSTRAINT "course_run_members_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_run_members" ADD CONSTRAINT "course_run_members_decided_by_id_actors_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_run_responses" ADD CONSTRAINT "course_run_responses_run_id_course_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."course_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_run_responses" ADD CONSTRAINT "course_run_responses_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_run_suggestions" ADD CONSTRAINT "course_run_suggestions_run_id_course_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."course_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_run_suggestions" ADD CONSTRAINT "course_run_suggestions_suggested_by_id_actors_id_fk" FOREIGN KEY ("suggested_by_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_run_suggestions" ADD CONSTRAINT "course_run_suggestions_decided_by_id_actors_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_run_weeks" ADD CONSTRAINT "course_run_weeks_run_id_course_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."course_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_runs" ADD CONSTRAINT "course_runs_course_id_courses_space_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("space_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_runs" ADD CONSTRAINT "course_runs_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_runs" ADD CONSTRAINT "course_runs_event_space_id_spaces_id_fk" FOREIGN KEY ("event_space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_runs" ADD CONSTRAINT "course_runs_created_by_id_actors_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "course_run_events_run_id_index" ON "course_run_events" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "course_run_members_run_id_status_status_at_index" ON "course_run_members" USING btree ("run_id","status","status_at");--> statement-breakpoint
CREATE INDEX "course_run_members_actor_id_index" ON "course_run_members" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "course_run_suggestions_run_id_status_index" ON "course_run_suggestions" USING btree ("run_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "course_run_weeks_run_id_number_index" ON "course_run_weeks" USING btree ("run_id","number");--> statement-breakpoint
CREATE INDEX "course_runs_course_id_starts_at_index" ON "course_runs" USING btree ("course_id","starts_at");--> statement-breakpoint
ALTER TABLE "course_enrollments" ADD CONSTRAINT "course_enrollments_run_id_course_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."course_runs"("id") ON DELETE set null ON UPDATE no action;