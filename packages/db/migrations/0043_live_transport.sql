CREATE TYPE "public"."live_transport" AS ENUM('mesh', 'livekit');--> statement-breakpoint
ALTER TABLE "live_rooms" ADD COLUMN "transport" "live_transport" DEFAULT 'mesh' NOT NULL;