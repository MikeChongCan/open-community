CREATE TABLE "newsletter_erased" (
	"community_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"erased_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "newsletter_erased_community_id_fingerprint_pk" PRIMARY KEY("community_id","fingerprint")
);
--> statement-breakpoint
ALTER TABLE "newsletter_erased" ADD CONSTRAINT "newsletter_erased_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;