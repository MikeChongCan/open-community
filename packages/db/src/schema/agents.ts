import { boolean, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt } from "./_shared";
import { actors, communities } from "./community";

/**
 * Agents as operators (issue #17): how external agents are woken (webhooks and a stream of wake-ups), the
 * members' "问知了" conversations with hand-off to a person, approval cards for agent DMs, and workflows.
 */

/**
 * Something an agent should hear about. Kept per agent: the SSE stream reads from here and webhook deliveries
 * point here. Payloads say what happened and where (ids only, never content); the agent reads the rest with its key.
 */
export const agentEvents = pgTable(
  "agent_events",
  {
    id: id(),
    agentId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    /** `mention`, `dm`, `post.created`, `comment.created`, `reply`, `member.joined`, `conversation.message`, `ping`. */
    type: text().notNull(),
    /** The outbox event it came from: one wake-up per agent and source event. */
    sourceEventId: uuid(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.agentId, t.id), uniqueIndex().on(t.agentId, t.sourceEventId, t.type)],
);

/** An agent's outbound webhook: the event types it wants, signed with its secret (HMAC-SHA256). */
export const agentWebhooks = pgTable(
  "agent_webhooks",
  {
    id: id(),
    agentId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    url: text().notNull(),
    /** Shown once when created (or rotated); used to sign every delivery. */
    secret: text().notNull(),
    /** Wake-up types it receives (empty: all of the agent's). */
    events: jsonb().$type<string[]>().notNull().default([]),
    active: boolean().notNull().default(true),
    createdById: uuid().references(() => actors.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.agentId)],
);

export const webhookDeliveryStatus = pgEnum("webhook_delivery_status", ["pending", "succeeded", "failed"]);

/** One wake-up sent (or being retried) to one webhook: the delivery log. */
export const agentWebhookDeliveries = pgTable(
  "agent_webhook_deliveries",
  {
    id: id(),
    webhookId: uuid().notNull().references(() => agentWebhooks.id, { onDelete: "cascade" }),
    agentEventId: uuid().notNull().references(() => agentEvents.id, { onDelete: "cascade" }),
    eventType: text().notNull(),
    status: webhookDeliveryStatus().notNull().default("pending"),
    attempts: integer().notNull().default(0),
    /** HTTP status of the last attempt (null: no response). */
    responseStatus: integer(),
    lastError: text(),
    lastAttemptAt: timestamp({ withTimezone: true }),
    deliveredAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.webhookId, t.id), uniqueIndex().on(t.webhookId, t.agentEventId)],
);

/**
 * A member's conversation with the community agent ("问知了"). `ai`: the agent answers; `handed_off`: the member
 * asked for a person ("已转人工"), the agent stops; `human`: a person took over ("AI 已暂停") until they hand it back.
 */
export const assistantConversationStatus = pgEnum("assistant_conversation_status", ["ai", "handed_off", "human"]);

export const assistantConversations = pgTable(
  "assistant_conversations",
  {
    id: id(),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    agentId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    memberId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    title: text().notNull(),
    status: assistantConversationStatus().notNull().default("ai"),
    handedOffAt: timestamp({ withTimezone: true }),
    handoffNote: text(),
    /** The person handling it while `human`. */
    takenOverById: uuid().references(() => actors.id, { onDelete: "set null" }),
    lastMessageAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.memberId, t.lastMessageAt), index().on(t.communityId, t.status, t.lastMessageAt), index().on(t.agentId, t.createdAt)],
);

export const assistantMessageRole = pgEnum("assistant_message_role", ["member", "agent", "human"]);

export type AssistantCitation = {
  n: number;
  type: "posts" | "comments" | "members" | "spaces" | "events" | "lessons";
  id: string;
  title: string;
  snippet: string;
  postId: string | null;
  spaceId: string | null;
  spaceName: string | null;
  courseId: string | null;
  courseName: string | null;
};

export const assistantMessages = pgTable(
  "assistant_messages",
  {
    id: id(),
    conversationId: uuid().notNull().references(() => assistantConversations.id, { onDelete: "cascade" }),
    role: assistantMessageRole().notNull(),
    /** The member, the agent, or the person who took over. */
    authorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    text: text().notNull(),
    /** Agent answers: the sources, numbered as cited in the text (only what the member could open). */
    citations: jsonb().$type<AssistantCitation[]>().notNull().default([]),
    /** Agent answers: whether a language model wrote it (else the cited passages stand alone). */
    generated: boolean().notNull().default(false),
    /** The member's 👍 (true) or 👎 (false) on an agent answer. */
    helpful: boolean(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.conversationId, t.id)],
);

export const agentDmRequestStatus = pgEnum("agent_dm_request_status", ["pending", "sent", "dismissed"]);

/**
 * An agent DM that waits for a person (approval card): the agent's approval rules name `chat.dm`, or it would go
 * to several members at once (群发私信). Approving sends it as the agent; members who refuse it are skipped.
 */
export const agentDmRequests = pgTable(
  "agent_dm_requests",
  {
    id: id(),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    agentId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    recipientIds: jsonb().$type<string[]>().notNull(),
    text: text().notNull(),
    reason: text(),
    /** The workflow that asked for it, if any. */
    workflowId: uuid(),
    status: agentDmRequestStatus().notNull().default("pending"),
    decidedById: uuid().references(() => actors.id, { onDelete: "set null" }),
    decidedAt: timestamp({ withTimezone: true }),
    /** After sending: how many went out and who was skipped. */
    result: jsonb().$type<{ sent: number; skipped: number }>(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.communityId, t.status, t.createdAt)],
);

/** What starts a workflow. */
export type WorkflowTrigger =
  | { kind: "member_joined" }
  | { kind: "post_created"; spaceId?: string | null }
  | { kind: "keyword"; keywords: string[]; spaceId?: string | null }
  | { kind: "event_ended"; spaceId?: string | null };

/** The one thing it does, as its agent. Changes to content land as suggestions or approval cards. */
export type WorkflowAction =
  | { kind: "agent_comment"; text?: string | null }
  | { kind: "ai_flag"; risk?: "low" | "medium" | "high" }
  | { kind: "ai_retitle" }
  | { kind: "ai_topic" }
  | { kind: "agent_dm"; text: string };

export const workflows = pgTable(
  "workflows",
  {
    id: id(),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    name: text().notNull(),
    enabled: boolean().notNull().default(true),
    /** The agent that acts (its permissions, approval rules, quota and skip rule apply). */
    agentId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    trigger: jsonb().$type<WorkflowTrigger>().notNull(),
    action: jsonb().$type<WorkflowAction>().notNull(),
    createdById: uuid().references(() => actors.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.communityId)],
);

export const workflowRunStatus = pgEnum("workflow_run_status", ["done", "suggested", "skipped", "failed"]);

/** One run of a workflow on one subject (a member, post, comment or event); at most one per subject. */
export const workflowRuns = pgTable(
  "workflow_runs",
  {
    id: id(),
    workflowId: uuid().notNull().references(() => workflows.id, { onDelete: "cascade" }),
    subjectType: text().notNull(),
    subjectId: uuid().notNull(),
    status: workflowRunStatus().notNull(),
    /** What happened, for the run log (e.g. the comment id, or why it was skipped). */
    detail: text(),
    /** Whether a language model wrote the content (else the non-LLM fallback). */
    generated: boolean().notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex().on(t.workflowId, t.subjectType, t.subjectId), index().on(t.workflowId, t.id)],
);
