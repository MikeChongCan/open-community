CREATE TABLE "space_read_states" (
	"space_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"last_read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "space_read_states_space_id_actor_id_pk" PRIMARY KEY("space_id","actor_id")
);
--> statement-breakpoint
ALTER TABLE "space_read_states" ADD CONSTRAINT "space_read_states_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "space_read_states" ADD CONSTRAINT "space_read_states_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;