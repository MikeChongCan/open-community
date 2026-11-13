CREATE TYPE "public"."course_access" AS ENUM('open', 'private', 'level', 'time');--> statement-breakpoint
CREATE TYPE "public"."course_drip_from" AS ENUM('enrollment', 'community_join');--> statement-breakpoint
CREATE TYPE "public"."course_enrollment_source" AS ENUM('self', 'manual', 'access_group', 'import');--> statement-breakpoint
CREATE TYPE "public"."course_role" AS ENUM('instructor', 'ta', 'student');--> statement-breakpoint
CREATE TYPE "public"."lesson_status" AS ENUM('draft', 'published');--> statement-breakpoint
CREATE TYPE "public"."section_drip" AS ENUM('none', 'days', 'date');--> statement-breakpoint
CREATE TABLE "course_enrollments" (
	"course_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"role" "course_role" DEFAULT 'student' NOT NULL,
	"source" "course_enrollment_source" DEFAULT 'self' NOT NULL,
	"unlock_all" boolean DEFAULT false NOT NULL,
	"enrolled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"last_lesson_id" uuid,
	"last_activity_at" timestamp with time zone,
	CONSTRAINT "course_enrollments_course_id_actor_id_pk" PRIMARY KEY("course_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "course_lessons" (
	"id" uuid PRIMARY KEY NOT NULL,
	"course_id" uuid NOT NULL,
	"section_id" uuid NOT NULL,
	"title" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"status" "lesson_status" DEFAULT 'draft' NOT NULL,
	"is_preview" boolean DEFAULT false NOT NULL,
	"blocks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"resources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"body_text" text DEFAULT '' NOT NULL,
	"discussion_post_id" uuid,
	"embedding" vector(1024),
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "course_sections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"course_id" uuid NOT NULL,
	"title" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"drip" "section_drip" DEFAULT 'none' NOT NULL,
	"drip_days" integer,
	"drip_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "course_sections_drip_days" CHECK ("course_sections"."drip_days" is null or "course_sections"."drip_days" between 0 and 999)
);
--> statement-breakpoint
CREATE TABLE "course_unlock_notices" (
	"section_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "course_unlock_notices_section_id_actor_id_pk" PRIMARY KEY("section_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "courses" (
	"space_id" uuid PRIMARY KEY NOT NULL,
	"cover_url" text,
	"access" "course_access" DEFAULT 'open' NOT NULL,
	"min_level" integer DEFAULT 1 NOT NULL,
	"min_days_since_join" integer DEFAULT 0 NOT NULL,
	"sequential" boolean DEFAULT false NOT NULL,
	"require_watch" boolean DEFAULT false NOT NULL,
	"watch_threshold" integer DEFAULT 90 NOT NULL,
	"drip_from" "course_drip_from" DEFAULT 'enrollment' NOT NULL,
	"notify_on_unlock" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "courses_watch_threshold" CHECK ("courses"."watch_threshold" between 1 and 100)
);
--> statement-breakpoint
CREATE TABLE "lesson_progress" (
	"lesson_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"course_id" uuid NOT NULL,
	"watched_percent" integer DEFAULT 0 NOT NULL,
	"completed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lesson_progress_lesson_id_actor_id_pk" PRIMARY KEY("lesson_id","actor_id")
);
--> statement-breakpoint
ALTER TABLE "course_enrollments" ADD CONSTRAINT "course_enrollments_course_id_courses_space_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("space_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_enrollments" ADD CONSTRAINT "course_enrollments_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_lessons" ADD CONSTRAINT "course_lessons_course_id_courses_space_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("space_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_lessons" ADD CONSTRAINT "course_lessons_section_id_course_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."course_sections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_lessons" ADD CONSTRAINT "course_lessons_discussion_post_id_posts_id_fk" FOREIGN KEY ("discussion_post_id") REFERENCES "public"."posts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_sections" ADD CONSTRAINT "course_sections_course_id_courses_space_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("space_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_unlock_notices" ADD CONSTRAINT "course_unlock_notices_section_id_course_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."course_sections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_unlock_notices" ADD CONSTRAINT "course_unlock_notices_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courses" ADD CONSTRAINT "courses_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lesson_progress" ADD CONSTRAINT "lesson_progress_lesson_id_course_lessons_id_fk" FOREIGN KEY ("lesson_id") REFERENCES "public"."course_lessons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lesson_progress" ADD CONSTRAINT "lesson_progress_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lesson_progress" ADD CONSTRAINT "lesson_progress_course_id_courses_space_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("space_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "course_enrollments_actor_id_index" ON "course_enrollments" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "course_lessons_section_id_position_index" ON "course_lessons" USING btree ("section_id","position");--> statement-breakpoint
CREATE INDEX "course_lessons_course_id_status_index" ON "course_lessons" USING btree ("course_id","status");--> statement-breakpoint
CREATE INDEX "course_lessons_search_idx" ON "course_lessons" USING gin (to_tsvector('simple', "title" || ' ' || "body_text"));--> statement-breakpoint
CREATE INDEX "course_sections_course_id_position_index" ON "course_sections" USING btree ("course_id","position");--> statement-breakpoint
CREATE INDEX "lesson_progress_actor_id_course_id_index" ON "lesson_progress" USING btree ("actor_id","course_id");