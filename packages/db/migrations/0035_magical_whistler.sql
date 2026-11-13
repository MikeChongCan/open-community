ALTER TABLE "course_lessons" ADD COLUMN "duration_seconds" integer;--> statement-breakpoint
ALTER TABLE "course_lessons" ADD COLUMN "thumbnail_url" text;--> statement-breakpoint
ALTER TABLE "course_lessons" ADD CONSTRAINT "course_lessons_duration_seconds" CHECK ("course_lessons"."duration_seconds" is null or "course_lessons"."duration_seconds" between 0 and 100000);