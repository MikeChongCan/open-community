CREATE TYPE "public"."event_rsvp_mode" AS ENUM('self', 'auto', 'invited');--> statement-breakpoint
CREATE TYPE "public"."event_invite_source" AS ENUM('space', 'manual');--> statement-breakpoint
CREATE TYPE "public"."event_location_type" AS ENUM('in_person', 'online', 'tbd');--> statement-breakpoint
CREATE TYPE "public"."event_reminder_anchor" AS ENUM('start', 'end');--> statement-breakpoint
CREATE TYPE "public"."event_reminder_audience" AS ENUM('going', 'not_going', 'invited');--> statement-breakpoint
CREATE TYPE "public"."event_rsvp_status" AS ENUM('going', 'not_going', 'waitlist');--> statement-breakpoint
CREATE TABLE "calendar_tokens" (
	"actor_id" uuid PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_tokens_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "event_guests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"status" "event_rsvp_status" NOT NULL,
	"token" text NOT NULL,
	"source_hash" text NOT NULL,
	"responded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_guests_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "event_hosts" (
	"event_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_hosts_event_id_actor_id_pk" PRIMARY KEY("event_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "event_invitations" (
	"event_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"source" "event_invite_source" NOT NULL,
	"invited_by_id" uuid,
	"notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_invitations_event_id_actor_id_pk" PRIMARY KEY("event_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "event_reminder_deliveries" (
	"reminder_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"send_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_reminder_deliveries_reminder_id_recipient_id_send_at_pk" PRIMARY KEY("reminder_id","recipient_id","send_at")
);
--> statement-breakpoint
CREATE TABLE "event_reminders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"anchor" "event_reminder_anchor" DEFAULT 'start' NOT NULL,
	"offset_minutes" integer NOT NULL,
	"audience" "event_reminder_audience" DEFAULT 'going' NOT NULL,
	"sender_id" uuid NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_by_id" uuid,
	"updated_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_rsvps" (
	"event_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"status" "event_rsvp_status" NOT NULL,
	"auto" boolean DEFAULT false NOT NULL,
	"responded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_rsvps_event_id_actor_id_pk" PRIMARY KEY("event_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "event_series" (
	"id" uuid PRIMARY KEY NOT NULL,
	"space_id" uuid NOT NULL,
	"rule" jsonb NOT NULL,
	"timezone" text NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "events" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"space_id" uuid NOT NULL,
	"series_id" uuid,
	"occurrence" integer,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"timezone" text NOT NULL,
	"location_type" "event_location_type" DEFAULT 'tbd' NOT NULL,
	"address" text,
	"url" text,
	"capacity" integer,
	"rsvp_restriction" jsonb,
	"public_rsvp" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "events_ends_after_start" CHECK ("events"."ends_at" >= "events"."starts_at")
);
--> statement-breakpoint
ALTER TABLE "actors" ADD COLUMN "timezone" text;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "event_rsvp_mode" "event_rsvp_mode" DEFAULT 'self' NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_tokens" ADD CONSTRAINT "calendar_tokens_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_guests" ADD CONSTRAINT "event_guests_event_id_events_post_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("post_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_hosts" ADD CONSTRAINT "event_hosts_event_id_events_post_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("post_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_hosts" ADD CONSTRAINT "event_hosts_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_invitations" ADD CONSTRAINT "event_invitations_event_id_events_post_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("post_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_invitations" ADD CONSTRAINT "event_invitations_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_invitations" ADD CONSTRAINT "event_invitations_invited_by_id_actors_id_fk" FOREIGN KEY ("invited_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_reminder_deliveries" ADD CONSTRAINT "event_reminder_deliveries_reminder_id_event_reminders_id_fk" FOREIGN KEY ("reminder_id") REFERENCES "public"."event_reminders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_reminders" ADD CONSTRAINT "event_reminders_event_id_events_post_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("post_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_reminders" ADD CONSTRAINT "event_reminders_sender_id_actors_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_reminders" ADD CONSTRAINT "event_reminders_created_by_id_actors_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_reminders" ADD CONSTRAINT "event_reminders_updated_by_id_actors_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_rsvps" ADD CONSTRAINT "event_rsvps_event_id_events_post_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("post_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_rsvps" ADD CONSTRAINT "event_rsvps_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_series" ADD CONSTRAINT "event_series_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_series" ADD CONSTRAINT "event_series_created_by_id_actors_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_series_id_event_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."event_series"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "event_guests_one_per_email" ON "event_guests" USING btree ("event_id",lower("email"));--> statement-breakpoint
CREATE INDEX "event_guests_source_hash_created_at_index" ON "event_guests" USING btree ("source_hash","created_at");--> statement-breakpoint
CREATE INDEX "event_hosts_actor_id_index" ON "event_hosts" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "event_invitations_actor_id_index" ON "event_invitations" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "event_reminders_event_id_index" ON "event_reminders" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "event_rsvps_event_id_status_responded_at_index" ON "event_rsvps" USING btree ("event_id","status","responded_at");--> statement-breakpoint
CREATE INDEX "event_rsvps_actor_id_index" ON "event_rsvps" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "events_space_id_starts_at_index" ON "events" USING btree ("space_id","starts_at");--> statement-breakpoint
CREATE INDEX "events_starts_at_index" ON "events" USING btree ("starts_at");--> statement-breakpoint
CREATE INDEX "events_series_id_starts_at_index" ON "events" USING btree ("series_id","starts_at");--> statement-breakpoint
-- Joining or leaving an event space, from any code path (manual, access groups, requests, imports), puts an event on
-- the outbox in the same transaction, so the worker invites late joiners and withdraws invitations and RSVPs of
-- members who left (see `@terminus/core` community-events).
CREATE FUNCTION "event_space_membership_changed"() RETURNS trigger AS $$
DECLARE
  row record;
  community uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN row := OLD; ELSE row := NEW; END IF;
  SELECT "community_id" INTO community FROM "spaces" WHERE "id" = row."space_id" AND "type" = 'events';
  IF community IS NOT NULL THEN
    INSERT INTO "outbox_events" ("id", "type", "payload") VALUES (
      -- A UUIDv7 (time-ordered, like the application's ids), so the outbox keeps delivering oldest first.
      encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) PLACING substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3) FROM 1 FOR 6), 52, 1), 53, 1), 'hex')::uuid,
      CASE WHEN TG_OP = 'DELETE' THEN 'events.member_left' ELSE 'events.member_joined' END,
      jsonb_build_object('communityId', community, 'actorId', row."actor_id", 'subjectType', 'space', 'subjectId', row."space_id")
    );
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "space_members_event_invitations" AFTER INSERT OR DELETE ON "space_members"
  FOR EACH ROW EXECUTE FUNCTION "event_space_membership_changed"();
