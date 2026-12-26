ALTER TABLE "commerce_stripe_customers" ADD COLUMN "livemode" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "commerce_stripe_customers" c SET "livemode" = true WHERE EXISTS (SELECT 1 FROM "commerce_stripe_subscriptions" s WHERE s."community_id" = c."community_id" AND s."customer_id" = c."customer_id" AND s."livemode");--> statement-breakpoint
ALTER TABLE "commerce_stripe_customers" DROP CONSTRAINT "commerce_stripe_customers_community_id_actor_id_pk";--> statement-breakpoint
ALTER TABLE "commerce_stripe_customers" ADD CONSTRAINT "commerce_stripe_customers_community_id_actor_id_livemode_pk" PRIMARY KEY("community_id","actor_id","livemode");
