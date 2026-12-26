DROP INDEX "newsletter_subscribers_confirmation_owed_idx";--> statement-breakpoint
ALTER TABLE "newsletter_broadcasts" ADD COLUMN "postal_address" text;--> statement-breakpoint
ALTER TABLE "newsletter_subscribers" ADD COLUMN "confirmation_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "newsletter_subscribers" ADD COLUMN "confirmation_retry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "newsletter_subscribers" ADD COLUMN "confirm_nonce" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
CREATE INDEX "newsletter_subscribers_confirmation_owed_idx" ON "newsletter_subscribers" USING btree ("confirmation_requested_at") WHERE "newsletter_subscribers"."confirmation_requested_at" is not null;