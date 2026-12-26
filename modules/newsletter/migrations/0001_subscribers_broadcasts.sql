CREATE TYPE "public"."newsletter_broadcast_status" AS ENUM('draft', 'scheduled', 'sending', 'sent', 'canceled');--> statement-breakpoint
CREATE TYPE "public"."newsletter_recipient_status" AS ENUM('queued', 'sending', 'sent', 'failed', 'bounced', 'complained', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."newsletter_subscriber_source" AS ENUM('form', 'member', 'purchase', 'import', 'admin');--> statement-breakpoint
CREATE TYPE "public"."newsletter_subscriber_status" AS ENUM('pending', 'confirmed', 'unsubscribed');--> statement-breakpoint
CREATE TABLE "newsletter_broadcast_recipients" (
	"broadcast_id" uuid NOT NULL,
	"subscriber_id" uuid NOT NULL,
	"email" text NOT NULL,
	"status" "newsletter_recipient_status" DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"claimed_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"error" text,
	CONSTRAINT "newsletter_broadcast_recipients_broadcast_id_subscriber_id_pk" PRIMARY KEY("broadcast_id","subscriber_id")
);
--> statement-breakpoint
CREATE TABLE "newsletter_broadcasts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"community_id" uuid NOT NULL,
	"created_by" uuid,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"audience" jsonb NOT NULL,
	"status" "newsletter_broadcast_status" DEFAULT 'draft' NOT NULL,
	"scheduled_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "newsletter_purchases" (
	"order_id" text PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"actor_id" uuid,
	"email" text,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"purchased_at" timestamp with time zone DEFAULT now() NOT NULL,
	"refunded_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "newsletter_settings" (
	"community_id" uuid PRIMARY KEY NOT NULL,
	"postal_address" text DEFAULT '' NOT NULL,
	"send_rate_per_minute" integer DEFAULT 120 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "newsletter_signup_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "newsletter_subscribers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"community_id" uuid NOT NULL,
	"email" text NOT NULL,
	"actor_id" uuid,
	"status" "newsletter_subscriber_status" NOT NULL,
	"source" "newsletter_subscriber_source" NOT NULL,
	"requested_at" timestamp with time zone,
	"request_ip" text,
	"confirmed_at" timestamp with time zone,
	"confirm_ip" text,
	"unsubscribed_at" timestamp with time zone,
	"confirmation_requested_at" timestamp with time zone,
	"confirmation_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "newsletter_broadcast_recipients" ADD CONSTRAINT "newsletter_broadcast_recipients_broadcast_id_newsletter_broadcasts_id_fk" FOREIGN KEY ("broadcast_id") REFERENCES "public"."newsletter_broadcasts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_broadcast_recipients" ADD CONSTRAINT "newsletter_broadcast_recipients_subscriber_id_newsletter_subscribers_id_fk" FOREIGN KEY ("subscriber_id") REFERENCES "public"."newsletter_subscribers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_broadcasts" ADD CONSTRAINT "newsletter_broadcasts_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_broadcasts" ADD CONSTRAINT "newsletter_broadcasts_created_by_actors_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_purchases" ADD CONSTRAINT "newsletter_purchases_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_purchases" ADD CONSTRAINT "newsletter_purchases_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_settings" ADD CONSTRAINT "newsletter_settings_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_subscribers" ADD CONSTRAINT "newsletter_subscribers_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_subscribers" ADD CONSTRAINT "newsletter_subscribers_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "newsletter_broadcast_recipients_broadcast_id_status_index" ON "newsletter_broadcast_recipients" USING btree ("broadcast_id","status");--> statement-breakpoint
CREATE INDEX "newsletter_broadcast_recipients_status_sent_at_index" ON "newsletter_broadcast_recipients" USING btree ("status","sent_at");--> statement-breakpoint
CREATE INDEX "newsletter_broadcasts_community_id_created_at_index" ON "newsletter_broadcasts" USING btree ("community_id","created_at");--> statement-breakpoint
CREATE INDEX "newsletter_broadcasts_status_scheduled_at_index" ON "newsletter_broadcasts" USING btree ("status","scheduled_at");--> statement-breakpoint
CREATE INDEX "newsletter_purchases_community_id_subject_type_subject_id_index" ON "newsletter_purchases" USING btree ("community_id","subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "newsletter_signup_attempts_client_hash_created_at_index" ON "newsletter_signup_attempts" USING btree ("client_hash","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "newsletter_subscribers_community_id_email_index" ON "newsletter_subscribers" USING btree ("community_id","email");--> statement-breakpoint
CREATE INDEX "newsletter_subscribers_community_id_status_index" ON "newsletter_subscribers" USING btree ("community_id","status");--> statement-breakpoint
CREATE INDEX "newsletter_subscribers_actor_id_index" ON "newsletter_subscribers" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "newsletter_subscribers_confirmation_owed_idx" ON "newsletter_subscribers" USING btree ("confirmation_requested_at") WHERE "newsletter_subscribers"."status" = 'pending' and "newsletter_subscribers"."confirmation_requested_at" is not null;