CREATE TABLE "worker_heartbeats" (
	"name" text PRIMARY KEY NOT NULL,
	"last_drain_at" timestamp with time zone NOT NULL
);
