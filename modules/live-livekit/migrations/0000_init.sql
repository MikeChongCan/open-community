CREATE TABLE "live_livekit_rooms" (
	"room_id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"name" text NOT NULL,
	"sid" text,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"last_event_at" timestamp with time zone,
	CONSTRAINT "live_livekit_rooms_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "live_livekit_webhook_events" (
	"id" text PRIMARY KEY NOT NULL,
	"event" text NOT NULL,
	"room_name" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "live_livekit_rooms" ADD CONSTRAINT "live_livekit_rooms_room_id_live_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."live_rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_livekit_rooms" ADD CONSTRAINT "live_livekit_rooms_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "live_livekit_webhook_events_received_at_index" ON "live_livekit_webhook_events" USING btree ("received_at");