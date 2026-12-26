CREATE TABLE "commerce_stripe_checkout_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "commerce_stripe_orders" ADD COLUMN "locale" text;--> statement-breakpoint
CREATE INDEX "commerce_stripe_checkout_attempts_key_created_at_index" ON "commerce_stripe_checkout_attempts" USING btree ("key","created_at");