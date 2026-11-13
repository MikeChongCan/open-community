ALTER TYPE "public"."upload_purpose" ADD VALUE 'page_image';--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "about" jsonb;