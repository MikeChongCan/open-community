CREATE TYPE "public"."agent_skip_rule" AS ENUM('off', 'any_human', 'staff', 'accepted');--> statement-breakpoint
CREATE TYPE "public"."agent_dm_request_status" AS ENUM('pending', 'sent', 'dismissed');--> statement-breakpoint
CREATE TYPE "public"."assistant_conversation_status" AS ENUM('ai', 'handed_off', 'human');--> statement-breakpoint
CREATE TYPE "public"."assistant_message_role" AS ENUM('member', 'agent', 'human');--> statement-breakpoint
CREATE TYPE "public"."webhook_delivery_status" AS ENUM('pending', 'succeeded', 'failed');--> statement-breakpoint
CREATE TYPE "public"."workflow_run_status" AS ENUM('done', 'suggested', 'skipped', 'failed');--> statement-breakpoint
ALTER TYPE "public"."review_reason" ADD VALUE IF NOT EXISTS 'agent_approval';--> statement-breakpoint
CREATE TABLE "agent_dm_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"recipient_ids" jsonb NOT NULL,
	"text" text NOT NULL,
	"reason" text,
	"workflow_id" uuid,
	"status" "agent_dm_request_status" DEFAULT 'pending' NOT NULL,
	"decided_by_id" uuid,
	"decided_at" timestamp with time zone,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"agent_id" uuid NOT NULL,
	"type" text NOT NULL,
	"source_event_id" uuid,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_webhook_deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"webhook_id" uuid NOT NULL,
	"agent_event_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"status" "webhook_delivery_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"response_status" integer,
	"last_error" text,
	"last_attempt_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_webhooks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"agent_id" uuid NOT NULL,
	"url" text NOT NULL,
	"secret" text NOT NULL,
	"events" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assistant_conversations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"title" text NOT NULL,
	"status" "assistant_conversation_status" DEFAULT 'ai' NOT NULL,
	"handed_off_at" timestamp with time zone,
	"handoff_note" text,
	"taken_over_by_id" uuid,
	"last_message_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assistant_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"role" "assistant_message_role" NOT NULL,
	"author_id" uuid NOT NULL,
	"text" text NOT NULL,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"generated" boolean DEFAULT false NOT NULL,
	"helpful" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workflow_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workflow_id" uuid NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"status" "workflow_run_status" NOT NULL,
	"detail" text,
	"generated" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workflows" (
	"id" uuid PRIMARY KEY NOT NULL,
	"community_id" uuid NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"agent_id" uuid NOT NULL,
	"trigger" jsonb NOT NULL,
	"action" jsonb NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "is_assistant" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "suggested_questions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "space_permissions" jsonb;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "approval_actions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "daily_quota" integer;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "skip_if_answered" "agent_skip_rule" DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "subscribed_events" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "subscribed_space_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "accepted_comment_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_dm_requests" ADD CONSTRAINT "agent_dm_requests_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_dm_requests" ADD CONSTRAINT "agent_dm_requests_agent_id_actors_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_dm_requests" ADD CONSTRAINT "agent_dm_requests_decided_by_id_actors_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_events" ADD CONSTRAINT "agent_events_agent_id_actors_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_webhook_deliveries" ADD CONSTRAINT "agent_webhook_deliveries_webhook_id_agent_webhooks_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."agent_webhooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_webhook_deliveries" ADD CONSTRAINT "agent_webhook_deliveries_agent_event_id_agent_events_id_fk" FOREIGN KEY ("agent_event_id") REFERENCES "public"."agent_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD CONSTRAINT "agent_webhooks_agent_id_actors_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD CONSTRAINT "agent_webhooks_created_by_id_actors_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_conversations" ADD CONSTRAINT "assistant_conversations_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_conversations" ADD CONSTRAINT "assistant_conversations_agent_id_actors_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_conversations" ADD CONSTRAINT "assistant_conversations_member_id_actors_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_conversations" ADD CONSTRAINT "assistant_conversations_taken_over_by_id_actors_id_fk" FOREIGN KEY ("taken_over_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_messages" ADD CONSTRAINT "assistant_messages_conversation_id_assistant_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."assistant_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_messages" ADD CONSTRAINT "assistant_messages_author_id_actors_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_workflow_id_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."workflows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_agent_id_actors_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."actors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_created_by_id_actors_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."actors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_dm_requests_community_id_status_created_at_index" ON "agent_dm_requests" USING btree ("community_id","status","created_at");--> statement-breakpoint
CREATE INDEX "agent_events_agent_id_id_index" ON "agent_events" USING btree ("agent_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_events_agent_id_source_event_id_type_index" ON "agent_events" USING btree ("agent_id","source_event_id","type");--> statement-breakpoint
CREATE INDEX "agent_webhook_deliveries_webhook_id_id_index" ON "agent_webhook_deliveries" USING btree ("webhook_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_webhook_deliveries_webhook_id_agent_event_id_index" ON "agent_webhook_deliveries" USING btree ("webhook_id","agent_event_id");--> statement-breakpoint
CREATE INDEX "agent_webhooks_agent_id_index" ON "agent_webhooks" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "assistant_conversations_member_id_last_message_at_index" ON "assistant_conversations" USING btree ("member_id","last_message_at");--> statement-breakpoint
CREATE INDEX "assistant_conversations_community_id_status_last_message_at_index" ON "assistant_conversations" USING btree ("community_id","status","last_message_at");--> statement-breakpoint
CREATE INDEX "assistant_conversations_agent_id_created_at_index" ON "assistant_conversations" USING btree ("agent_id","created_at");--> statement-breakpoint
CREATE INDEX "assistant_messages_conversation_id_id_index" ON "assistant_messages" USING btree ("conversation_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_runs_workflow_id_subject_type_subject_id_index" ON "workflow_runs" USING btree ("workflow_id","subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "workflow_runs_workflow_id_id_index" ON "workflow_runs" USING btree ("workflow_id","id");--> statement-breakpoint
CREATE INDEX "workflows_community_id_index" ON "workflows" USING btree ("community_id");--> statement-breakpoint
CREATE INDEX "audit_log_actor_id_created_at_index" ON "audit_log" USING btree ("actor_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_log_via_agent_id_created_at_index" ON "audit_log" USING btree ("via_agent_id","created_at");