CREATE TABLE "paywall_stripe_config" (
	"community_id" uuid PRIMARY KEY NOT NULL,
	"stripe_key_env" text NOT NULL,
	"webhook_secret_env" text NOT NULL,
	"last_backfill_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "paywall_stripe_issues" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"subscription_id" text NOT NULL,
	"kind" text NOT NULL,
	"email" text,
	"price_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "paywall_stripe_mappings" (
	"community_id" uuid NOT NULL,
	"price_id" text NOT NULL,
	"access_group_id" uuid NOT NULL,
	CONSTRAINT "paywall_stripe_mappings_community_id_price_id_access_group_id_pk" PRIMARY KEY("community_id","price_id","access_group_id")
);
--> statement-breakpoint
CREATE TABLE "paywall_stripe_subscriptions" (
	"community_id" uuid NOT NULL,
	"subscription_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"email" text,
	"actor_id" uuid,
	"status" text NOT NULL,
	"price_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"current_period_end" bigint,
	"last_event_created" bigint DEFAULT 0 NOT NULL,
	"canceled" boolean DEFAULT false NOT NULL,
	CONSTRAINT "paywall_stripe_subscriptions_community_id_subscription_id_pk" PRIMARY KEY("community_id","subscription_id")
);
--> statement-breakpoint
ALTER TABLE "paywall_stripe_config" ADD CONSTRAINT "paywall_stripe_config_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paywall_stripe_issues" ADD CONSTRAINT "paywall_stripe_issues_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paywall_stripe_mappings" ADD CONSTRAINT "paywall_stripe_mappings_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paywall_stripe_mappings" ADD CONSTRAINT "paywall_stripe_mappings_access_group_id_access_groups_id_fk" FOREIGN KEY ("access_group_id") REFERENCES "public"."access_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paywall_stripe_subscriptions" ADD CONSTRAINT "paywall_stripe_subscriptions_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paywall_stripe_subscriptions" ADD CONSTRAINT "paywall_stripe_subscriptions_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "paywall_stripe_issues_community_id_resolved_at_index" ON "paywall_stripe_issues" USING btree ("community_id","resolved_at");--> statement-breakpoint
CREATE UNIQUE INDEX "paywall_stripe_issues_one_open" ON "paywall_stripe_issues" USING btree ("community_id","subscription_id","kind",coalesce("email", ''),coalesce("price_id", '')) WHERE "paywall_stripe_issues"."resolved_at" is null;--> statement-breakpoint
CREATE INDEX "paywall_stripe_mappings_access_group_id_index" ON "paywall_stripe_mappings" USING btree ("access_group_id");--> statement-breakpoint
CREATE INDEX "paywall_stripe_subscriptions_community_id_actor_id_index" ON "paywall_stripe_subscriptions" USING btree ("community_id","actor_id");