CREATE TYPE "public"."point_event_kind" AS ENUM('like_received', 'like_removed', 'reset');--> statement-breakpoint
CREATE TABLE "member_points" (
	"actor_id" uuid NOT NULL,
	"community_id" uuid NOT NULL,
	"points" integer DEFAULT 0 NOT NULL,
	"level" integer DEFAULT 1 NOT NULL,
	"reset_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_points_actor_id_pk" PRIMARY KEY("actor_id")
);
--> statement-breakpoint
CREATE TABLE "point_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"kind" "point_event_kind" NOT NULL,
	"points" integer NOT NULL,
	"giver_id" uuid,
	"subject_type" text,
	"subject_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "dm_min_level" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "levels" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "write_min_level" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "member_points" ADD CONSTRAINT "member_points_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_points" ADD CONSTRAINT "member_points_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "point_events" ADD CONSTRAINT "point_events_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "point_events" ADD CONSTRAINT "point_events_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "point_events" ADD CONSTRAINT "point_events_giver_id_actors_id_fk" FOREIGN KEY ("giver_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "member_points_community_id_points_index" ON "member_points" USING btree ("community_id","points");--> statement-breakpoint
CREATE INDEX "point_events_community_id_created_at_index" ON "point_events" USING btree ("community_id","created_at");--> statement-breakpoint
CREATE INDEX "point_events_actor_id_created_at_index" ON "point_events" USING btree ("actor_id","created_at");--> statement-breakpoint
CREATE INDEX "point_events_actor_id_subject_id_giver_id_index" ON "point_events" USING btree ("actor_id","subject_id","giver_id");--> statement-breakpoint
-- Backfill: every existing like (a person's first reaction on someone else's post or comment) becomes a
-- like_received event; agents' likes and self-likes give nothing, and agents earn nothing.
INSERT INTO "point_events" ("id", "community_id", "actor_id", "kind", "points", "giver_id", "subject_type", "subject_id", "created_at")
SELECT gen_random_uuid(), owner."community_id", owner."id", 'like_received', 1, giver."id", l."subject_type", l."subject_id", l."created_at"
FROM (
	SELECT r."subject_type"::text AS "subject_type", r."subject_id", r."actor_id", min(r."created_at") AS "created_at",
		coalesce(p."author_id", c."author_id") AS "owner_id"
	FROM "reactions" r
	LEFT JOIN "posts" p ON r."subject_type" = 'post' AND p."id" = r."subject_id"
	LEFT JOIN "comments" c ON r."subject_type" = 'comment' AND c."id" = r."subject_id"
	WHERE r."subject_type" IN ('post', 'comment')
	GROUP BY r."subject_type", r."subject_id", r."actor_id", p."author_id", c."author_id"
) l
JOIN "actors" owner ON owner."id" = l."owner_id" AND owner."kind" = 'human'
JOIN "actors" giver ON giver."id" = l."actor_id" AND giver."kind" = 'human' AND giver."community_id" = owner."community_id"
WHERE l."actor_id" <> l."owner_id";
--> statement-breakpoint
INSERT INTO "member_points" ("actor_id", "community_id", "points", "level")
SELECT e."actor_id", e."community_id", sum(e."points")::int,
	CASE
		WHEN sum(e."points") >= 33015 THEN 9 WHEN sum(e."points") >= 8015 THEN 8 WHEN sum(e."points") >= 2015 THEN 7
		WHEN sum(e."points") >= 515 THEN 6 WHEN sum(e."points") >= 155 THEN 5 WHEN sum(e."points") >= 65 THEN 4
		WHEN sum(e."points") >= 20 THEN 3 WHEN sum(e."points") >= 5 THEN 2 ELSE 1
	END
FROM "point_events" e
GROUP BY e."actor_id", e."community_id";
