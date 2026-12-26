CREATE TABLE "commerce_stripe_config" (
	"community_id" uuid PRIMARY KEY NOT NULL,
	"stripe_key_env" text NOT NULL,
	"webhook_secret_env" text NOT NULL,
	"stripe_account_id" text,
	"automatic_tax" boolean DEFAULT false NOT NULL,
	"collect_billing_address" boolean DEFAULT false NOT NULL,
	"last_webhook_at" timestamp with time zone,
	"last_webhook_type" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_stripe_events" (
	"community_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"type" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commerce_stripe_events_community_id_event_id_pk" PRIMARY KEY("community_id","event_id")
);
--> statement-breakpoint
CREATE TABLE "commerce_stripe_orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"course_id" uuid,
	"course_name" text NOT NULL,
	"actor_id" uuid,
	"email" text,
	"stripe_account_id" text,
	"checkout_session_id" text NOT NULL,
	"payment_intent_id" text,
	"stripe_price_id" text,
	"amount" integer NOT NULL,
	"currency" text NOT NULL,
	"amount_refunded" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"review_reason" text,
	"guest" boolean DEFAULT false NOT NULL,
	"claim_hash" text,
	"claimed_at" timestamp with time zone,
	"account_created" boolean DEFAULT false NOT NULL,
	"client_hash" text,
	"receipt_url" text,
	"livemode" boolean DEFAULT false NOT NULL,
	"last_event_id" text,
	"last_event_created" bigint DEFAULT 0 NOT NULL,
	"paid_at" timestamp with time zone,
	"refunded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commerce_stripe_products" (
	"course_id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"stripe_account_id" text,
	"stripe_product_id" text,
	"stripe_price_id" text NOT NULL,
	"amount" integer NOT NULL,
	"currency" text NOT NULL,
	"allow_promotion_codes" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "commerce_stripe_config" ADD CONSTRAINT "commerce_stripe_config_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_stripe_events" ADD CONSTRAINT "commerce_stripe_events_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_stripe_orders" ADD CONSTRAINT "commerce_stripe_orders_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_stripe_orders" ADD CONSTRAINT "commerce_stripe_orders_course_id_courses_space_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("space_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_stripe_orders" ADD CONSTRAINT "commerce_stripe_orders_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_stripe_products" ADD CONSTRAINT "commerce_stripe_products_course_id_courses_space_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("space_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_stripe_products" ADD CONSTRAINT "commerce_stripe_products_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "commerce_stripe_orders_checkout_session_id_index" ON "commerce_stripe_orders" USING btree ("checkout_session_id");--> statement-breakpoint
CREATE INDEX "commerce_stripe_orders_payment_intent_id_index" ON "commerce_stripe_orders" USING btree ("payment_intent_id");--> statement-breakpoint
CREATE INDEX "commerce_stripe_orders_community_id_created_at_index" ON "commerce_stripe_orders" USING btree ("community_id","created_at");--> statement-breakpoint
CREATE INDEX "commerce_stripe_orders_community_id_actor_id_index" ON "commerce_stripe_orders" USING btree ("community_id","actor_id");--> statement-breakpoint
CREATE INDEX "commerce_stripe_orders_community_id_course_id_index" ON "commerce_stripe_orders" USING btree ("community_id","course_id");--> statement-breakpoint
CREATE INDEX "commerce_stripe_orders_client_hash_created_at_index" ON "commerce_stripe_orders" USING btree ("client_hash","created_at");--> statement-breakpoint
CREATE INDEX "commerce_stripe_products_community_id_index" ON "commerce_stripe_products" USING btree ("community_id");