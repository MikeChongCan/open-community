CREATE TYPE "public"."live_role" AS ENUM('host', 'guest', 'viewer');--> statement-breakpoint
CREATE TYPE "public"."live_room_state" AS ENUM('live', 'ended');--> statement-breakpoint
CREATE TABLE "live_participants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"room_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"role" "live_role" NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"left_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kicked" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "live_rooms" (
	"id" uuid PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"community_id" uuid NOT NULL,
	"host_actor_id" uuid NOT NULL,
	"state" "live_room_state" DEFAULT 'live' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "live_rooms_eventId_unique" UNIQUE("event_id")
);
--> statement-breakpoint
CREATE TABLE "live_signals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"room_id" uuid NOT NULL,
	"from_participant_id" uuid NOT NULL,
	"to_participant_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "live_participants" ADD CONSTRAINT "live_participants_room_id_live_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."live_rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_participants" ADD CONSTRAINT "live_participants_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_rooms" ADD CONSTRAINT "live_rooms_event_id_events_post_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("post_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_rooms" ADD CONSTRAINT "live_rooms_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_rooms" ADD CONSTRAINT "live_rooms_host_actor_id_actors_id_fk" FOREIGN KEY ("host_actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_signals" ADD CONSTRAINT "live_signals_room_id_live_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."live_rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_signals" ADD CONSTRAINT "live_signals_from_participant_id_live_participants_id_fk" FOREIGN KEY ("from_participant_id") REFERENCES "public"."live_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_signals" ADD CONSTRAINT "live_signals_to_participant_id_live_participants_id_fk" FOREIGN KEY ("to_participant_id") REFERENCES "public"."live_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "live_participants_one_active" ON "live_participants" USING btree ("room_id","actor_id") WHERE "live_participants"."left_at" is null;--> statement-breakpoint
CREATE INDEX "live_participants_room_id_actor_id_index" ON "live_participants" USING btree ("room_id","actor_id");--> statement-breakpoint
CREATE INDEX "live_signals_to_participant_id_id_index" ON "live_signals" USING btree ("to_participant_id","id");--> statement-breakpoint
CREATE INDEX "live_signals_room_id_created_at_index" ON "live_signals" USING btree ("room_id","created_at");