CREATE TYPE "public"."waitlist_status" AS ENUM('pending', 'confirmed', 'invited', 'joined', 'removed');--> statement-breakpoint
CREATE TABLE "landing_page_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"source" text NOT NULL,
	"html" text NOT NULL,
	"styles" text DEFAULT '' NOT NULL,
	"title" text,
	"description" text,
	"og_image_url" text,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "landing_pages" (
	"community_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"published_version_id" uuid,
	"draft_version_id" uuid,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "landing_pages_community_id_locale_pk" PRIMARY KEY("community_id","locale")
);
--> statement-breakpoint
CREATE TABLE "waitlist_confirm_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"entry_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "waitlist_confirm_tokens_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "waitlist_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"locale" text NOT NULL,
	"source" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"referral_code" text NOT NULL,
	"referred_by_id" uuid,
	"status" "waitlist_status" DEFAULT 'pending' NOT NULL,
	"newsletter" boolean DEFAULT false NOT NULL,
	"confirmation_sent_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"invited_at" timestamp with time zone,
	"invite_id" uuid,
	"joined_at" timestamp with time zone,
	"user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "waitlist_entries_referralCode_unique" UNIQUE("referral_code")
);
--> statement-breakpoint
CREATE TABLE "waitlist_signup_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"client_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invite_links" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "landing_page_versions" ADD CONSTRAINT "landing_page_versions_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landing_page_versions" ADD CONSTRAINT "landing_page_versions_created_by_id_actors_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landing_pages" ADD CONSTRAINT "landing_pages_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landing_pages" ADD CONSTRAINT "landing_pages_published_version_id_landing_page_versions_id_fk" FOREIGN KEY ("published_version_id") REFERENCES "public"."landing_page_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landing_pages" ADD CONSTRAINT "landing_pages_draft_version_id_landing_page_versions_id_fk" FOREIGN KEY ("draft_version_id") REFERENCES "public"."landing_page_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_confirm_tokens" ADD CONSTRAINT "waitlist_confirm_tokens_entry_id_waitlist_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."waitlist_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_referred_by_id_waitlist_entries_id_fk" FOREIGN KEY ("referred_by_id") REFERENCES "public"."waitlist_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_invite_id_invite_links_id_fk" FOREIGN KEY ("invite_id") REFERENCES "public"."invite_links"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "landing_page_versions_community_id_locale_created_at_index" ON "landing_page_versions" USING btree ("community_id","locale","created_at");--> statement-breakpoint
CREATE INDEX "waitlist_confirm_tokens_entry_id_created_at_index" ON "waitlist_confirm_tokens" USING btree ("entry_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "waitlist_entries_community_id_email_index" ON "waitlist_entries" USING btree ("community_id","email");--> statement-breakpoint
CREATE INDEX "waitlist_entries_community_id_status_created_at_index" ON "waitlist_entries" USING btree ("community_id","status","created_at");--> statement-breakpoint
CREATE INDEX "waitlist_entries_referred_by_id_index" ON "waitlist_entries" USING btree ("referred_by_id");--> statement-breakpoint
CREATE INDEX "waitlist_signup_attempts_client_hash_created_at_index" ON "waitlist_signup_attempts" USING btree ("client_hash","created_at");--> statement-breakpoint
CREATE INDEX "invite_links_community_id_email_index" ON "invite_links" USING btree ("community_id","email");