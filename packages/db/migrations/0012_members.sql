CREATE TYPE "public"."profile_field_type" AS ENUM('short_text', 'long_text', 'dropdown', 'link', 'number', 'multi_select', 'location', 'headline');--> statement-breakpoint
CREATE TABLE "invite_link_tags" (
	"invite_link_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	CONSTRAINT "invite_link_tags_invite_link_id_tag_id_pk" PRIMARY KEY("invite_link_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "member_follows" (
	"follower_id" uuid NOT NULL,
	"followed_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_follows_follower_id_followed_id_pk" PRIMARY KEY("follower_id","followed_id"),
	CONSTRAINT "member_follows_not_self" CHECK ("member_follows"."follower_id" <> "member_follows"."followed_id")
);
--> statement-breakpoint
CREATE TABLE "member_tag_assignments" (
	"tag_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"assigned_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_tag_assignments_tag_id_actor_id_pk" PRIMARY KEY("tag_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "member_tags" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"name" text NOT NULL,
	"emoji" text,
	"image_url" text,
	"color" text DEFAULT '#F3F1EC' NOT NULL,
	"is_public" boolean DEFAULT true NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_tags_one_icon" CHECK (num_nonnulls("member_tags"."emoji", "member_tags"."image_url") <= 1)
);
--> statement-breakpoint
CREATE TABLE "profile_field_values" (
	"field_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"value" jsonb NOT NULL,
	"lat" double precision,
	"lng" double precision,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_field_values_field_id_actor_id_pk" PRIMARY KEY("field_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "profile_fields" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"type" "profile_field_type" NOT NULL,
	"label" text NOT NULL,
	"description" text,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"required" boolean DEFAULT false NOT NULL,
	"on_signup" boolean DEFAULT false NOT NULL,
	"member_editable" boolean DEFAULT true NOT NULL,
	"admin_only" boolean DEFAULT false NOT NULL,
	"show_on_profile" boolean DEFAULT true NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "actors" ADD COLUMN "show_in_directory" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "actors" ADD COLUMN "last_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "directory_filters" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "invite_link_tags" ADD CONSTRAINT "invite_link_tags_invite_link_id_invite_links_id_fk" FOREIGN KEY ("invite_link_id") REFERENCES "public"."invite_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite_link_tags" ADD CONSTRAINT "invite_link_tags_tag_id_member_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."member_tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_follows" ADD CONSTRAINT "member_follows_follower_id_actors_id_fk" FOREIGN KEY ("follower_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_follows" ADD CONSTRAINT "member_follows_followed_id_actors_id_fk" FOREIGN KEY ("followed_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_tag_assignments" ADD CONSTRAINT "member_tag_assignments_tag_id_member_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."member_tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_tag_assignments" ADD CONSTRAINT "member_tag_assignments_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_tag_assignments" ADD CONSTRAINT "member_tag_assignments_assigned_by_id_actors_id_fk" FOREIGN KEY ("assigned_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_tags" ADD CONSTRAINT "member_tags_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_field_values" ADD CONSTRAINT "profile_field_values_field_id_profile_fields_id_fk" FOREIGN KEY ("field_id") REFERENCES "public"."profile_fields"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_field_values" ADD CONSTRAINT "profile_field_values_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_fields" ADD CONSTRAINT "profile_fields_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "member_follows_followed_id_index" ON "member_follows" USING btree ("followed_id");--> statement-breakpoint
CREATE INDEX "member_tag_assignments_actor_id_index" ON "member_tag_assignments" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "member_tags_community_id_position_index" ON "member_tags" USING btree ("community_id","position");--> statement-breakpoint
CREATE INDEX "profile_field_values_actor_id_index" ON "profile_field_values" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "profile_fields_community_id_position_index" ON "profile_fields" USING btree ("community_id","position");--> statement-breakpoint
CREATE INDEX "comments_author_id_created_at_index" ON "comments" USING btree ("author_id","created_at");--> statement-breakpoint
CREATE INDEX "posts_author_id_created_at_index" ON "posts" USING btree ("author_id","created_at");