import { timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, lt } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import { BROADCAST_WAKEUPS, WAKEUP_TYPES, agentViewer, assertAgentAdmin, presentWebhook } from "./agents";
import { audit } from "./audit";
import { loadRoom } from "./chat";
import { DomainError, type Ctx } from "./context";
import { MAX_DELIVERY_ATTEMPTS, type DomainEvent, type EventHandlers } from "./events";
import { loadSpaceAccess } from "./permissions";
import { namingHiddenAuthor } from "./post-privacy";
import { mentionedActorIds } from "./richtext";

const { actors, agentEvents, agents, agentWebhookDeliveries, agentWebhooks, chatMessages, chatParticipants, comments, outboxEvents, posts } = schema;

/**
 * Waking external agents (issue #17). The worker turns domain events into wake-ups for the agents they concern
 * (`agent_events`): mentions, DMs, replies to the agent, Ask messages, and, for agents subscribed to them,
 * new posts and new members. Each wake-up is offered on the agent's server-sent event stream
 * (`/api/v1/agents/me/events`) and POSTed to its webhooks, signed with HMAC-SHA256 and retried with backoff by
 * the outbox worker; the delivery log keeps every attempt. Payloads carry ids, never content: the agent reads
 * what it needs with its own key, so what it may see is checked as on any request. `actorId` is null when it would tell
 * who wrote a post whose author is hidden: checked when the wake-up is handed over, since an admin may hide it later.
 */

export type WakeupType = (typeof WAKEUP_TYPES)[number];
export type Fetch = (input: string, init: RequestInit) => Promise<Response>;

const READ_SCOPES = ["posts.read", "spaces.read", "chat.read", "comments.read"];

/** Whether the agent may read the space (or room) right now, as on its own requests (its matrix included). */
async function agentCanRead(db: Db, agentId: string, where: { spaceId?: string; roomId?: string }) {
  const viewer = await agentViewer(db, agentId, READ_SCOPES);
  if (!viewer) return false;
  const ctx: Ctx = { db, viewer };
  try {
    if (where.spaceId) await loadSpaceAccess(ctx, where.spaceId);
    if (where.roomId) await loadRoom(ctx, where.roomId);
    return true;
  } catch (error) {
    if (error instanceof DomainError) return false;
    throw error;
  }
}

/** Active agents among these actors. */
async function activeAgents(db: Db, ids: string[]) {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: actors.id })
    .from(actors)
    .where(and(inArray(actors.id, [...new Set(ids)]), eq(actors.kind, "agent"), eq(actors.status, "active")));
  return rows.map((r) => r.id);
}

/**
 * Records a wake-up for an agent (once per source event and type) and queues it for each of its webhooks that
 * takes this type. Returns the wake-up id, or null when it was already recorded.
 */
export async function wakeAgent(
  db: Db,
  input: {
    agentId: string;
    communityId: string;
    type: WakeupType;
    sourceEventId: string | null;
    actorId: string;
    subject: { type: string; id: string };
    where?: Record<string, string | null | undefined>;
    /** A test ping goes to this webhook only, whatever its event types. */
    webhookId?: string;
  },
) {
  return db.transaction(async (tx) => {
    const id = Bun.randomUUIDv7();
    const payload = {
      id,
      type: input.type,
      agentId: input.agentId,
      communityId: input.communityId,
      actorId: input.actorId,
      subject: input.subject,
      ...Object.fromEntries(Object.entries(input.where ?? {}).filter(([, v]) => v != null)),
      occurredAt: new Date().toISOString(),
    };
    const [row] = await tx
      .insert(agentEvents)
      .values({ id, agentId: input.agentId, type: input.type, sourceEventId: input.sourceEventId, payload })
      .onConflictDoNothing()
      .returning({ id: agentEvents.id });
    if (!row) return null;
    const hooks = await tx.select().from(agentWebhooks).where(and(eq(agentWebhooks.agentId, input.agentId), eq(agentWebhooks.active, true)));
    const wanted = input.webhookId ? hooks.filter((h) => h.id === input.webhookId) : hooks.filter((h) => h.events.length === 0 || h.events.includes(input.type));
    for (const hook of wanted) {
      const [delivery] = await tx.insert(agentWebhookDeliveries).values({ webhookId: hook.id, agentEventId: row.id, eventType: input.type }).returning();
      await tx.insert(outboxEvents).values({
        type: "agent_webhook.deliver",
        payload: { subjectType: "agent_webhook_delivery", subjectId: delivery!.id, actorId: input.agentId, communityId: input.communityId },
      });
    }
    return row.id;
  });
}

// --- From domain events to wake-ups ------------------------------------------------------------------

async function subscribers(db: Db, communityId: string, type: (typeof BROADCAST_WAKEUPS)[number], spaceId?: string) {
  const rows = await db
    .select({ id: actors.id, events: agents.subscribedEvents, spaceIds: agents.subscribedSpaceIds })
    .from(agents)
    .innerJoin(actors, eq(actors.id, agents.actorId))
    .where(and(eq(actors.communityId, communityId), eq(actors.status, "active")));
  return rows.filter((r) => r.events.includes(type) && (!spaceId || r.spaceIds.length === 0 || r.spaceIds.includes(spaceId))).map((r) => r.id);
}

/** Stored wake-ups as the agent may get them now. */
async function handedOver(db: Db, agentId: string, rows: { id: string; payload: unknown }[]): Promise<Wakeup[]> {
  const wakeups = rows.map((r) => r.payload as Wakeup);
  const secret = await namingHiddenAuthor(
    // Agents never moderate, whatever role they carry.
    { db, viewer: { id: agentId, kind: "agent", role: "member" } },
    wakeups.map((w) => ({ id: w.id, actorId: w.actorId, subjectType: w.subject.type, subjectId: w.subject.id })),
  );
  return wakeups.map((w) => (secret.has(w.id) ? { ...w, actorId: null } : w));
}

async function onPostPublished(db: Db, event: DomainEvent) {
  if (event.payload.status && event.payload.status !== "published") return;
  const [post] = await db.select().from(posts).where(eq(posts.id, event.subjectId));
  if (!post || post.status !== "published" || post.deletedAt) return;
  const base = { communityId: event.communityId, sourceEventId: event.id, actorId: post.authorId, subject: { type: "post", id: post.id }, where: { spaceId: post.spaceId, postId: post.id } };
  const mentioned = new Set(await activeAgents(db, mentionedActorIds(post.body)));
  for (const agentId of mentioned) {
    if (agentId !== post.authorId && (await agentCanRead(db, agentId, { spaceId: post.spaceId }))) await wakeAgent(db, { ...base, agentId, type: "mention" });
  }
  // Mentioned agents already heard about it.
  for (const agentId of await subscribers(db, event.communityId, "post.created", post.spaceId)) {
    if (!mentioned.has(agentId) && agentId !== post.authorId && (await agentCanRead(db, agentId, { spaceId: post.spaceId }))) await wakeAgent(db, { ...base, agentId, type: "post.created" });
  }
}

async function onComment(db: Db, event: DomainEvent) {
  if (event.payload.held) return;
  const [row] = await db.select({ comment: comments, post: posts }).from(comments).innerJoin(posts, eq(posts.id, comments.postId)).where(eq(comments.id, event.subjectId));
  if (!row || row.comment.status !== "published" || row.comment.deletedAt) return;
  const { comment, post } = row;
  const base = {
    communityId: event.communityId,
    sourceEventId: event.id,
    actorId: comment.authorId,
    subject: { type: "comment", id: comment.id },
    where: { spaceId: post.spaceId, postId: post.id, parentId: comment.parentId },
  };
  const [parent] = comment.parentId ? await db.select({ authorId: comments.authorId }).from(comments).where(eq(comments.id, comment.parentId)) : [];
  const repliedTo = await activeAgents(db, [post.authorId, parent?.authorId].filter((id): id is string => !!id));
  const mentioned = await activeAgents(db, mentionedActorIds(comment.body));
  for (const agentId of new Set([...mentioned, ...repliedTo])) {
    if (agentId === comment.authorId || !(await agentCanRead(db, agentId, { spaceId: post.spaceId }))) continue;
    await wakeAgent(db, { ...base, agentId, type: mentioned.includes(agentId) ? "mention" : "reply" });
  }
}

async function onMessage(db: Db, event: DomainEvent) {
  const [message] = await db.select().from(chatMessages).where(eq(chatMessages.id, event.subjectId));
  if (!message || message.deletedAt) return;
  const participants = await db.select({ id: chatParticipants.actorId }).from(chatParticipants).where(eq(chatParticipants.roomId, message.roomId));
  const inRoom = await activeAgents(db, participants.map((p) => p.id));
  const mentioned = await activeAgents(db, mentionedActorIds(message.body));
  const base = { communityId: event.communityId, sourceEventId: event.id, actorId: message.authorId, subject: { type: "message", id: message.id }, where: { roomId: message.roomId, parentId: message.parentId } };
  for (const agentId of new Set([...inRoom, ...mentioned])) {
    if (agentId === message.authorId || !(await agentCanRead(db, agentId, { roomId: message.roomId }))) continue;
    await wakeAgent(db, { ...base, agentId, type: mentioned.includes(agentId) ? "mention" : "dm" });
  }
}

async function onMemberJoined(db: Db, event: DomainEvent) {
  const [member] = await db.select({ kind: actors.kind }).from(actors).where(eq(actors.id, event.subjectId));
  if (member?.kind !== "human") return;
  for (const agentId of await subscribers(db, event.communityId, "member.joined")) {
    await wakeAgent(db, { agentId, communityId: event.communityId, type: "member.joined", sourceEventId: event.id, actorId: event.subjectId, subject: { type: "actor", id: event.subjectId } });
  }
}

/** A member wrote to the agent in Ask while it answers (an external agent can reply through the API). */
async function onAssistantMessage(db: Db, event: DomainEvent) {
  const agentId = String(event.payload.agentId ?? "");
  if (!agentId || event.payload.status !== "ai") return;
  await wakeAgent(db, {
    agentId,
    communityId: event.communityId,
    type: "conversation.message",
    sourceEventId: event.id,
    actorId: event.actorId,
    subject: { type: "assistant_message", id: event.subjectId },
    where: { conversationId: String(event.payload.conversationId) },
  });
}

// --- Webhook delivery ---------------------------------------------------------------------------------

/** `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">` with the webhook's secret. */
export function signWebhook(secret: string, body: string, timestamp = Math.floor(Date.now() / 1000)) {
  const mac = new Bun.CryptoHasher("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${mac}`;
}

/** Checks a signature (for receivers, and tests); `toleranceSeconds` guards against replays. */
export function verifyWebhookSignature(secret: string, body: string, header: string, toleranceSeconds = 300, now = Math.floor(Date.now() / 1000)) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || Math.abs(now - t) > toleranceSeconds || !parts.v1) return false;
  const expected = Buffer.from(signWebhook(secret, body, t).split("v1=")[1]!);
  const given = Buffer.from(parts.v1);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * One attempt at a delivery. Success (2xx) or the last allowed attempt settles it; any other failure throws, so
 * the outbox retries the event with exponential backoff (2, 4, 8, 16 s …).
 */
export async function deliverWebhook(db: Db, deliveryId: string, fetchImpl: Fetch) {
  const [row] = await db
    .select({ delivery: agentWebhookDeliveries, hook: agentWebhooks, event: agentEvents })
    .from(agentWebhookDeliveries)
    .innerJoin(agentWebhooks, eq(agentWebhooks.id, agentWebhookDeliveries.webhookId))
    .innerJoin(agentEvents, eq(agentEvents.id, agentWebhookDeliveries.agentEventId))
    .where(eq(agentWebhookDeliveries.id, deliveryId));
  if (!row || row.delivery.status !== "pending") return;
  if (!row.hook.active) {
    await db.update(agentWebhookDeliveries).set({ status: "failed", lastError: "Webhook turned off" }).where(eq(agentWebhookDeliveries.id, deliveryId));
    return;
  }
  const [wakeup] = await handedOver(db, row.event.agentId, [row.event]);
  const body = JSON.stringify(wakeup);
  const attempts = row.delivery.attempts + 1;
  let status: number | null = null;
  let error: string | null = null;
  try {
    const res = await fetchImpl(row.hook.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "Terminus-Webhooks/1",
        "x-terminus-event": row.event.type,
        "x-terminus-delivery": row.delivery.id,
        "x-terminus-signature": signWebhook(row.hook.secret, body),
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    status = res.status;
    if (!res.ok) error = `HTTP ${res.status}`;
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const ok = error === null;
  const final = ok || attempts >= MAX_DELIVERY_ATTEMPTS;
  await db
    .update(agentWebhookDeliveries)
    .set({
      attempts,
      responseStatus: status,
      lastError: error,
      lastAttemptAt: new Date(),
      status: ok ? "succeeded" : final ? "failed" : "pending",
      deliveredAt: ok ? new Date() : null,
    })
    .where(eq(agentWebhookDeliveries.id, deliveryId));
  if (!final) throw new Error(`Webhook delivery failed (attempt ${attempts}): ${error}`);
}

/** Worker handlers: wake-ups from domain events, and webhook deliveries. */
export function agentEventHandlers(deps: { fetch?: Fetch } = {}): EventHandlers {
  const fetchImpl = deps.fetch ?? ((input, init) => fetch(input, init));
  return {
    "posts.create": [(e, { db }) => onPostPublished(db, e)],
    "posts.publish": [(e, { db }) => onPostPublished(db, e)],
    "comments.create": [(e, { db }) => onComment(db, e)],
    "messages.create": [(e, { db }) => onMessage(db, e)],
    "member.joined": [(e, { db }) => onMemberJoined(db, e)],
    "assistant.message": [(e, { db }) => onAssistantMessage(db, e)],
    "agent_webhook.deliver": [(e, { db }) => deliverWebhook(db, e.subjectId, fetchImpl)],
  };
}

// --- Webhook management (human admins) -------------------------------------------------------------------

const newSecret = () => `whsec_${Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url")}`;

async function loadWebhook(ctx: Ctx, input: { agentId: string; webhookId: string }) {
  const [row] = await ctx.db
    .select({ hook: agentWebhooks })
    .from(agentWebhooks)
    .innerJoin(actors, eq(actors.id, agentWebhooks.agentId))
    .where(and(eq(agentWebhooks.id, input.webhookId), eq(agentWebhooks.agentId, input.agentId), eq(actors.communityId, ctx.viewer.communityId)));
  if (!row) throw new DomainError("NOT_FOUND", "Webhook not found", "WEBHOOK_NOT_FOUND");
  return row.hook;
}

function checkUrl(url: string) {
  const u = new URL(url);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname))) {
    throw new DomainError("BAD_REQUEST", "Webhooks need an https URL", "WEBHOOKS_NEED_HTTPS_URL");
  }
}

function checkEvents(events: string[]) {
  if (events.some((e) => !(WAKEUP_TYPES as readonly string[]).includes(e))) throw new DomainError("BAD_REQUEST", "Unknown event type", "UNKNOWN_EVENT_TYPE");
  return [...new Set(events)];
}

/** Adds a webhook; the signing secret is returned once. */
export async function createAgentWebhook(ctx: Ctx, input: { agentId: string; url: string; events: string[] }) {
  assertAgentAdmin(ctx);
  const [agent] = await ctx.db
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.id, input.agentId), eq(actors.communityId, ctx.viewer.communityId), eq(actors.kind, "agent")));
  if (!agent) throw new DomainError("NOT_FOUND", "Agent not found", "AGENT_NOT_FOUND");
  checkUrl(input.url);
  const secret = newSecret();
  const hook = await ctx.db.transaction(async (tx) => {
    const [hook] = await tx.insert(agentWebhooks).values({ agentId: input.agentId, url: input.url, secret, events: checkEvents(input.events), createdById: ctx.viewer.id }).returning();
    await audit(ctx, tx, "agents.webhookCreated", "agent_webhook", hook!.id, { agentId: input.agentId, url: input.url });
    return hook!;
  });
  return { ...presentWebhook(hook), secret };
}

export async function updateAgentWebhook(ctx: Ctx, input: { agentId: string; webhookId: string; url?: string; events?: string[]; active?: boolean; rotateSecret?: boolean }) {
  assertAgentAdmin(ctx);
  await loadWebhook(ctx, input);
  if (input.url) checkUrl(input.url);
  const secret = input.rotateSecret ? newSecret() : undefined;
  const hook = await ctx.db.transaction(async (tx) => {
    const [hook] = await tx
      .update(agentWebhooks)
      .set({ url: input.url, events: input.events && checkEvents(input.events), active: input.active, secret })
      .where(eq(agentWebhooks.id, input.webhookId))
      .returning();
    await audit(ctx, tx, "agents.webhookUpdated", "agent_webhook", input.webhookId, { agentId: input.agentId, rotated: !!secret, active: input.active });
    return hook!;
  });
  return { ...presentWebhook(hook), secret: secret ?? null };
}

export async function deleteAgentWebhook(ctx: Ctx, input: { agentId: string; webhookId: string }) {
  assertAgentAdmin(ctx);
  await loadWebhook(ctx, input);
  await ctx.db.transaction(async (tx) => {
    await tx.delete(agentWebhooks).where(eq(agentWebhooks.id, input.webhookId));
    await audit(ctx, tx, "agents.webhookDeleted", "agent_webhook", input.webhookId, { agentId: input.agentId });
  });
  return { ok: true as const };
}

/** The delivery log, newest first. */
export async function listWebhookDeliveries(ctx: Ctx, input: { agentId: string; webhookId: string; cursor?: string; limit: number }) {
  assertAgentAdmin(ctx);
  await loadWebhook(ctx, input);
  const rows = await ctx.db
    .select()
    .from(agentWebhookDeliveries)
    .where(and(eq(agentWebhookDeliveries.webhookId, input.webhookId), input.cursor ? lt(agentWebhookDeliveries.id, input.cursor) : undefined))
    .orderBy(desc(agentWebhookDeliveries.id))
    .limit(input.limit + 1);
  const items = rows.slice(0, input.limit);
  return {
    items: items.map((d) => ({
      id: d.id,
      eventType: d.eventType,
      agentEventId: d.agentEventId,
      status: d.status,
      attempts: d.attempts,
      responseStatus: d.responseStatus,
      lastError: d.lastError,
      lastAttemptAt: d.lastAttemptAt,
      deliveredAt: d.deliveredAt,
      createdAt: d.createdAt,
    })),
    nextCursor: rows.length > input.limit ? items[items.length - 1]!.id : null,
  };
}

/** Sends a `ping` wake-up to the agent (its stream and this webhook), to test the connection. */
export async function pingAgentWebhook(ctx: Ctx, input: { agentId: string; webhookId: string }) {
  assertAgentAdmin(ctx);
  const hook = await loadWebhook(ctx, input);
  await wakeAgent(ctx.db, {
    agentId: hook.agentId,
    communityId: ctx.viewer.communityId,
    type: "ping",
    sourceEventId: null,
    actorId: ctx.viewer.id,
    subject: { type: "agent_webhook", id: hook.id },
    webhookId: hook.id,
  });
  return { ok: true as const };
}

// --- The agent's own side (its API key) --------------------------------------------------------------------

function assertAgentSelf(ctx: Ctx) {
  if (ctx.viewer.kind !== "agent") throw new DomainError("FORBIDDEN", "Only agents have wake-ups", "AGENTS_HAVE_WAKE_UPS");
}

/** Wake-ups after a cursor (oldest first), for agents that poll instead of streaming. */
export async function listWakeups(ctx: Ctx, input: { after?: string; limit: number }) {
  assertAgentSelf(ctx);
  const rows = await ctx.db
    .select()
    .from(agentEvents)
    .where(and(eq(agentEvents.agentId, ctx.viewer.id), input.after ? gt(agentEvents.id, input.after) : undefined))
    .orderBy(input.after ? asc(agentEvents.id) : desc(agentEvents.id))
    .limit(input.limit);
  const items = await handedOver(ctx.db, ctx.viewer.id, input.after ? rows : rows.reverse());
  return { items, cursor: items.at(-1)?.id ?? input.after ?? null };
}

export type Wakeup = { id: string; type: string; agentId: string; communityId: string; actorId: string | null; subject: { type: string; id: string }; occurredAt: string } & Record<string, unknown>;

/**
 * The agent's wake-ups as server-sent events: everything after `after` (or from now), then new ones as they come.
 * Wake-ups are stored, so the stream works across API and worker processes; it polls every `pollMs`.
 */
export async function* agentEventStream(ctx: Ctx, input: { after?: string }, signal?: AbortSignal, pollMs = 1000): AsyncGenerator<Wakeup> {
  assertAgentSelf(ctx);
  let cursor = input.after;
  if (!cursor) {
    const [latest] = await ctx.db.select({ id: agentEvents.id }).from(agentEvents).where(eq(agentEvents.agentId, ctx.viewer.id)).orderBy(desc(agentEvents.id)).limit(1);
    cursor = latest?.id;
  }
  while (!signal?.aborted) {
    const rows = await ctx.db
      .select()
      .from(agentEvents)
      .where(and(eq(agentEvents.agentId, ctx.viewer.id), cursor ? gt(agentEvents.id, cursor) : undefined))
      .orderBy(asc(agentEvents.id))
      .limit(100);
    for (const wakeup of await handedOver(ctx.db, ctx.viewer.id, rows)) {
      cursor = wakeup.id;
      yield wakeup;
    }
    if (rows.length < 100) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, pollMs);
        signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
      });
    }
  }
}
