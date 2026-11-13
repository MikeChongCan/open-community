CREATE TYPE "public"."nudge_status" AS ENUM('suggested', 'sent', 'dismissed');--> statement-breakpoint
CREATE TYPE "public"."submission_comment_kind" AS ENUM('feedback', 'comment');--> statement-breakpoint
CREATE TYPE "public"."submission_comment_status" AS ENUM('draft', 'published', 'discarded');--> statement-breakpoint
CREATE TYPE "public"."submission_status" AS ENUM('draft', 'submitted', 'reviewed');--> statement-breakpoint
CREATE TABLE "assignment_reminders" (
	"lesson_id" uuid NOT NULL,
	"block_id" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assignment_reminders_lesson_id_block_id_actor_id_due_at_pk" PRIMARY KEY("lesson_id","block_id","actor_id","due_at")
);
--> statement-breakpoint
CREATE TABLE "assignment_submissions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"course_id" uuid NOT NULL,
	"lesson_id" uuid NOT NULL,
	"block_id" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"body" jsonb NOT NULL,
	"body_text" text DEFAULT '' NOT NULL,
	"status" "submission_status" DEFAULT 'draft' NOT NULL,
	"submitted_at" timestamp with time zone,
	"reviewed_at" timestamp with time zone,
	"reviewed_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "course_certificates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"course_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"recipient_name" text NOT NULL,
	"course_name" text NOT NULL,
	"community_name" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "course_certificates_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "course_nudges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"course_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"message" text,
	"status" "nudge_status" DEFAULT 'suggested' NOT NULL,
	"suggested_by_id" uuid,
	"via_agent_id" uuid,
	"decided_by_id" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quiz_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"course_id" uuid NOT NULL,
	"lesson_id" uuid NOT NULL,
	"block_id" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"answers" jsonb NOT NULL,
	"correct" integer NOT NULL,
	"total" integer NOT NULL,
	"score" integer NOT NULL,
	"passed" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "submission_comments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"submission_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"via_agent_id" uuid,
	"drafted_by_id" uuid,
	"kind" "submission_comment_kind" NOT NULL,
	"status" "submission_comment_status" DEFAULT 'published' NOT NULL,
	"body" jsonb NOT NULL,
	"body_text" text DEFAULT '' NOT NULL,
	"decided_by_id" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "issue_certificates" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "assignment_reminders" ADD CONSTRAINT "assignment_reminders_lesson_id_course_lessons_id_fk" FOREIGN KEY ("lesson_id") REFERENCES "public"."course_lessons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_reminders" ADD CONSTRAINT "assignment_reminders_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_course_id_courses_space_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("space_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_lesson_id_course_lessons_id_fk" FOREIGN KEY ("lesson_id") REFERENCES "public"."course_lessons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_reviewed_by_id_actors_id_fk" FOREIGN KEY ("reviewed_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_certificates" ADD CONSTRAINT "course_certificates_course_id_courses_space_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("space_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_certificates" ADD CONSTRAINT "course_certificates_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_nudges" ADD CONSTRAINT "course_nudges_course_id_courses_space_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("space_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_nudges" ADD CONSTRAINT "course_nudges_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_nudges" ADD CONSTRAINT "course_nudges_suggested_by_id_actors_id_fk" FOREIGN KEY ("suggested_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_nudges" ADD CONSTRAINT "course_nudges_via_agent_id_actors_id_fk" FOREIGN KEY ("via_agent_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_nudges" ADD CONSTRAINT "course_nudges_decided_by_id_actors_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quiz_attempts" ADD CONSTRAINT "quiz_attempts_course_id_courses_space_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("space_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quiz_attempts" ADD CONSTRAINT "quiz_attempts_lesson_id_course_lessons_id_fk" FOREIGN KEY ("lesson_id") REFERENCES "public"."course_lessons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quiz_attempts" ADD CONSTRAINT "quiz_attempts_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_comments" ADD CONSTRAINT "submission_comments_submission_id_assignment_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."assignment_submissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_comments" ADD CONSTRAINT "submission_comments_author_id_actors_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_comments" ADD CONSTRAINT "submission_comments_via_agent_id_actors_id_fk" FOREIGN KEY ("via_agent_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_comments" ADD CONSTRAINT "submission_comments_drafted_by_id_actors_id_fk" FOREIGN KEY ("drafted_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submission_comments" ADD CONSTRAINT "submission_comments_decided_by_id_actors_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "assignment_submissions_lesson_id_block_id_actor_id_index" ON "assignment_submissions" USING btree ("lesson_id","block_id","actor_id");--> statement-breakpoint
CREATE INDEX "assignment_submissions_course_id_status_index" ON "assignment_submissions" USING btree ("course_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "course_certificates_course_id_actor_id_index" ON "course_certificates" USING btree ("course_id","actor_id");--> statement-breakpoint
CREATE INDEX "course_nudges_course_id_status_index" ON "course_nudges" USING btree ("course_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "course_nudges_one_open" ON "course_nudges" USING btree ("course_id","actor_id") WHERE "course_nudges"."status" = 'suggested';--> statement-breakpoint
CREATE INDEX "quiz_attempts_lesson_id_block_id_actor_id_index" ON "quiz_attempts" USING btree ("lesson_id","block_id","actor_id");--> statement-breakpoint
CREATE INDEX "quiz_attempts_course_id_actor_id_index" ON "quiz_attempts" USING btree ("course_id","actor_id");--> statement-breakpoint
CREATE INDEX "submission_comments_submission_id_created_at_index" ON "submission_comments" USING btree ("submission_id","created_at");--> statement-breakpoint
CREATE INDEX "submission_comments_status_index" ON "submission_comments" USING btree ("status");