ALTER TYPE "public"."course_access" ADD VALUE 'paid';--> statement-breakpoint
ALTER TYPE "public"."course_enrollment_source" ADD VALUE 'purchase';--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "slug" text;--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "public_sales_page" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "subtitle" text;--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "preview_video_url" text;--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "outcomes" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "instructor_bio" text;--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "faq" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX "courses_slug_index" ON "courses" USING btree ("slug");--> statement-breakpoint
-- Existing courses get a sales-page slug: their space's slug when it is URL-safe, else one derived from the space id.
UPDATE "courses" AS c SET "slug" = CASE WHEN s."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(s."slug") <= 80 THEN s."slug" ELSE 'course-' || right(replace(c."space_id"::text, '-', ''), 12) END FROM "spaces" AS s WHERE s."id" = c."space_id" AND c."slug" IS NULL;
