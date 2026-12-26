CREATE TABLE "waitlist_surveys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"entry_id" uuid,
	"token_hash" text NOT NULL,
	"locale" text NOT NULL,
	"found_via" text,
	"found_via_other" text,
	"goal" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone,
	CONSTRAINT "waitlist_surveys_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "waitlist_surveys" ADD CONSTRAINT "waitlist_surveys_entry_id_waitlist_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."waitlist_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "waitlist_surveys_entry_id_created_at_index" ON "waitlist_surveys" USING btree ("entry_id","created_at");--> statement-breakpoint
CREATE INDEX "waitlist_surveys_created_at_index" ON "waitlist_surveys" USING btree ("created_at");