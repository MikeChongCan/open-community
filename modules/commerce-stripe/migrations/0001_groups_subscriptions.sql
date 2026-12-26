CREATE TABLE "commerce_stripe_customers" (
	"community_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"customer_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commerce_stripe_customers_community_id_actor_id_pk" PRIMARY KEY("community_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "commerce_stripe_groups" (
	"access_group_id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"mode" text DEFAULT 'free' NOT NULL,
	"slug" text NOT NULL,
	"public_sales_page" boolean DEFAULT false NOT NULL,
	"subtitle" text,
	"highlights" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"allow_promotion_codes" boolean DEFAULT false NOT NULL,
	"stripe_product_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_stripe_plans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"access_group_id" uuid,
	"course_id" uuid,
	"interval" text NOT NULL,
	"stripe_product_id" text,
	"stripe_price_id" text NOT NULL,
	"amount" integer NOT NULL,
	"currency" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"adopted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commerce_stripe_plans_one_target" CHECK (num_nonnulls("commerce_stripe_plans"."access_group_id", "commerce_stripe_plans"."course_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "commerce_stripe_subscriptions" (
	"community_id" uuid NOT NULL,
	"subscription_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"actor_id" uuid,
	"email" text,
	"status" text NOT NULL,
	"price_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"current_period_end" bigint,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"past_due_since" timestamp with time zone,
	"canceled_at" timestamp with time zone,
	"livemode" boolean DEFAULT false NOT NULL,
	"checkout_session_id" text,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commerce_stripe_subscriptions_community_id_subscription_id_pk" PRIMARY KEY("community_id","subscription_id")
);
--> statement-breakpoint
ALTER TABLE "commerce_stripe_config" ADD COLUMN "currency" text DEFAULT 'usd' NOT NULL;--> statement-breakpoint
ALTER TABLE "commerce_stripe_config" ADD COLUMN "past_due_grace_days" integer DEFAULT 7 NOT NULL;--> statement-breakpoint
ALTER TABLE "commerce_stripe_orders" ADD COLUMN "target_type" text DEFAULT 'course' NOT NULL;--> statement-breakpoint
ALTER TABLE "commerce_stripe_orders" ADD COLUMN "access_group_id" uuid;--> statement-breakpoint
ALTER TABLE "commerce_stripe_orders" ADD COLUMN "plan_id" uuid;--> statement-breakpoint
ALTER TABLE "commerce_stripe_orders" ADD COLUMN "mode" text DEFAULT 'payment' NOT NULL;--> statement-breakpoint
ALTER TABLE "commerce_stripe_orders" ADD COLUMN "subscription_id" text;--> statement-breakpoint
ALTER TABLE "commerce_stripe_customers" ADD CONSTRAINT "commerce_stripe_customers_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_stripe_customers" ADD CONSTRAINT "commerce_stripe_customers_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_stripe_groups" ADD CONSTRAINT "commerce_stripe_groups_access_group_id_access_groups_id_fk" FOREIGN KEY ("access_group_id") REFERENCES "public"."access_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_stripe_groups" ADD CONSTRAINT "commerce_stripe_groups_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_stripe_plans" ADD CONSTRAINT "commerce_stripe_plans_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_stripe_plans" ADD CONSTRAINT "commerce_stripe_plans_access_group_id_access_groups_id_fk" FOREIGN KEY ("access_group_id") REFERENCES "public"."access_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_stripe_plans" ADD CONSTRAINT "commerce_stripe_plans_course_id_courses_space_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("space_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_stripe_subscriptions" ADD CONSTRAINT "commerce_stripe_subscriptions_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_stripe_subscriptions" ADD CONSTRAINT "commerce_stripe_subscriptions_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_stripe_customers_community_id_customer_id_index" ON "commerce_stripe_customers" USING btree ("community_id","customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_stripe_groups_community_id_slug_index" ON "commerce_stripe_groups" USING btree ("community_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_stripe_plans_community_id_stripe_price_id_index" ON "commerce_stripe_plans" USING btree ("community_id","stripe_price_id");--> statement-breakpoint
CREATE INDEX "commerce_stripe_plans_access_group_id_index" ON "commerce_stripe_plans" USING btree ("access_group_id");--> statement-breakpoint
CREATE INDEX "commerce_stripe_plans_course_id_index" ON "commerce_stripe_plans" USING btree ("course_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_stripe_plans_one_active_group" ON "commerce_stripe_plans" USING btree ("access_group_id","interval") WHERE "commerce_stripe_plans"."active" and "commerce_stripe_plans"."access_group_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_stripe_plans_one_active_course" ON "commerce_stripe_plans" USING btree ("course_id","interval") WHERE "commerce_stripe_plans"."active" and "commerce_stripe_plans"."course_id" is not null;--> statement-breakpoint
CREATE INDEX "commerce_stripe_subscriptions_community_id_actor_id_index" ON "commerce_stripe_subscriptions" USING btree ("community_id","actor_id");--> statement-breakpoint
CREATE INDEX "commerce_stripe_subscriptions_community_id_customer_id_index" ON "commerce_stripe_subscriptions" USING btree ("community_id","customer_id");--> statement-breakpoint
CREATE INDEX "commerce_stripe_subscriptions_status_synced_at_index" ON "commerce_stripe_subscriptions" USING btree ("status","synced_at");--> statement-breakpoint
ALTER TABLE "commerce_stripe_orders" ADD CONSTRAINT "commerce_stripe_orders_access_group_id_access_groups_id_fk" FOREIGN KEY ("access_group_id") REFERENCES "public"."access_groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commerce_stripe_orders_community_id_access_group_id_index" ON "commerce_stripe_orders" USING btree ("community_id","access_group_id");--> statement-breakpoint
CREATE INDEX "commerce_stripe_orders_subscription_id_index" ON "commerce_stripe_orders" USING btree ("subscription_id");