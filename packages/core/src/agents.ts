import { and, count, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { schema, type Conn, type Db } from "@terminus/db";
import { admitMember } from "./access";
import { loadActorSummaries } from "./actors";
import { agentPolicy, issueApiKey } from "./apikeys";
import { audit, notify } from "./audit";
import { DomainError, type AgentPolicy, type Ctx, type Viewer } from "./context";
import { moderatesSpace, type AgentSpaceAction } from "./permissions";

const {
  actors,
  agentDmRequests,
  agents,
  agentWebhooks,
  apiKeys,
  assistantConversations,
  assistantMessages,
  auditLog,
  comments,
  spaceMembers,
  spaces,
} = schema;

/**
 * Agent management (issue #17): admins create and configure the community's agents (profile, owner, prompt,
 * suggested questions), issue and revoke their scoped API keys, and set what applies to everything an agent does,
 * whichever key it uses (`AgentPolicy`): the space × action matrix, actions that wait for a person, a daily quota
 * and the "skip if someone already answered" rule. Human admins only: agents never manage agents.
 */

/** Actions an admin can make wait for a person: agent posts and comments are held for review; agent DMs become approval cards. */
export const APPROVAL_ACTIONS = ["posts.create", "comments.create", "chat.dm"] as const;
export const AGENT_SPACE_ACTIONS: AgentSpaceAction[] = ["read", "comment", "post", "chat", "moderate"];

/** Wake-ups meant for the agent: always recorded (stream) and sent to webhooks that take them. */
export const DIRECT_WAKEUPS = ["mention", "dm", "reply", "conversation.message"] as const;
/** Community-wide wake-ups, only for agents subscribed to them. */
export const BROADCAST_WAKEUPS = ["post.created", "member.joined"] as const;
export const WAKEUP_TYPES = [...DIRECT_WAKEUPS, ...BROADCAST_WAKEUPS, "ping"] as const;

/**
 * Estimated time saved (analytics): every agent answer a member did not rate 👎, in a conversation that was not
 * handed to a person, plus every top-level agent comment, saves the time someone would spend finding and writing it.
 */
export const MINUTES_SAVED_PER_ANSWER = 5;

/** How an external agent connects (shown on the admin page; the API's origin is the client's). */
export const AGENT_CONNECTION = {
  mcpPath: "/mcp",
  transport: "streamable-http",
  auth: "Authorization: Bearer <API key>",
  toolNaming: "posts.create → posts_create",
  eventsPath: "/api/v1/agents/me/events",
  signatureHeader: "X-Terminus-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of `${t}.${body}`>",
} as const;

/** Managing agents: human admins (a person, also when using their own API key). */
export function assertAgentAdmin(ctx: Ctx) {
  if (ctx.viewer.kind !== "human" || ctx.viewer.role !== "admin") throw new DomainError("FORBIDDEN", "Only human admins manage agents", "HUMAN_ADMINS_MANAGE_AGENTS");
}

/** Reading the AI inbox and approval cards: human admins and moderators. */
export function assertAgentStaff(ctx: Ctx) {
  if (ctx.viewer.kind !== "human" || (ctx.viewer.role !== "admin" && ctx.viewer.role !== "moderator")) {
    throw new DomainError("FORBIDDEN", "Only admins and moderators can do this", "STAFF_ONLY");
  }
}

async function loadAgent(ctx: Ctx, agentId: string) {
  const [row] = await ctx.db
    .select({ actor: actors, agent: agents })
    .from(agents)
    .innerJoin(actors, eq(actors.id, agents.actorId))
    .where(and(eq(agents.actorId, agentId), eq(actors.communityId, ctx.viewer.communityId)));
  if (!row) throw new DomainError("NOT_FOUND", "Agent not found", "AGENT_NOT_FOUND");
  return row;
}

/** A viewer for an agent acting on its own (workflows, approved cards): its policy applies, like on its own requests. */
export async function agentViewer(db: Db, agentId: string, actions: string[]): Promise<Viewer | null> {
  const [actor] = await db.select().from(actors).where(eq(actors.id, agentId));
  if (!actor || actor.kind !== "agent" || actor.status !== "active") return null;
  const agent = await agentPolicy(db, agentId);
  return { id: actor.id, communityId: actor.communityId, kind: "agent", role: actor.role, scopes: { actions }, ...(agent ? { agent } : {}) };
}

/** Writes per agent since a time (from the audit log). */
async function actionCounts(db: Conn, agentIds: string[], since: Date) {
  if (agentIds.length === 0) return new Map<string, number>();
  const rows = await db
    .select({ id: auditLog.actorId, n: count() })
    .from(auditLog)
    .where(and(inArray(auditLog.actorId, agentIds), gte(auditLog.createdAt, since)))
    .groupBy(auditLog.actorId);
  return new Map(rows.map((r) => [r.id, r.n]));
}

const startOfUtcDay = () => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
};

export async function listAgents(ctx: Ctx) {
  assertAgentAdmin(ctx);
  const rows = await ctx.db
    .select({ actor: actors, agent: agents })
    .from(agents)
    .innerJoin(actors, eq(actors.id, agents.actorId))
    .where(eq(actors.communityId, ctx.viewer.communityId))
    .orderBy(desc(agents.isBuiltin), actors.displayName);
  const ids = rows.map((r) => r.actor.id);
  const [owners, week, keys, pending] = await Promise.all([
    loadActorSummaries(ctx, rows.map((r) => r.agent.ownerActorId)),
    actionCounts(ctx.db, ids, new Date(Date.now() - 7 * 86_400_000)),
    ids.length ? ctx.db.select().from(apiKeys).where(and(inArray(apiKeys.actorId, ids), isNull(apiKeys.revokedAt))) : [],
    pendingApprovalCount(ctx),
  ]);
  return {
    items: rows.map(({ actor, agent }) => {
      const own = keys.filter((k) => k.actorId === actor.id && (!k.expiresAt || k.expiresAt > new Date()));
      return {
        id: actor.id,
        handle: actor.handle,
        displayName: actor.displayName,
        avatarUrl: actor.avatarUrl,
        headline: actor.headline,
        description: agent.description,
        status: actor.status === "active" ? ("active" as const) : ("deactivated" as const),
        isBuiltin: agent.isBuiltin,
        isAssistant: agent.isAssistant,
        owner: agent.ownerActorId ? (owners.get(agent.ownerActorId) ?? null) : null,
        scopes: [...new Set(own.flatMap((k) => k.scopes.actions))],
        keyCount: own.length,
        actionsThisWeek: week.get(actor.id) ?? 0,
      };
    }),
    pendingApprovals: pending,
    connection: AGENT_CONNECTION,
  };
}

async function presentAgent(ctx: Ctx, agentId: string) {
  const { actor, agent } = await loadAgent(ctx, agentId);
  const [owners, keys, hooks, today, week] = await Promise.all([
    loadActorSummaries(ctx, [agent.ownerActorId]),
    ctx.db.select().from(apiKeys).where(eq(apiKeys.actorId, agentId)).orderBy(desc(apiKeys.createdAt)),
    ctx.db.select().from(agentWebhooks).where(eq(agentWebhooks.agentId, agentId)).orderBy(desc(agentWebhooks.createdAt)),
    actionCounts(ctx.db, [agentId], startOfUtcDay()),
    actionCounts(ctx.db, [agentId], new Date(Date.now() - 7 * 86_400_000)),
  ]);
  return {
    id: actor.id,
    handle: actor.handle,
    displayName: actor.displayName,
    avatarUrl: actor.avatarUrl,
    headline: actor.headline,
    bio: actor.bio,
    status: actor.status === "active" ? ("active" as const) : ("deactivated" as const),
    isBuiltin: agent.isBuiltin,
    isAssistant: agent.isAssistant,
    owner: agent.ownerActorId ? (owners.get(agent.ownerActorId) ?? null) : null,
    description: agent.description,
    model: agent.model,
    systemPrompt: agent.systemPrompt,
    capabilities: agent.capabilities,
    suggestedQuestions: agent.suggestedQuestions,
    spacePermissions: agent.spacePermissions,
    approvalActions: agent.approvalActions,
    dailyQuota: agent.dailyQuota,
    skipIfAnswered: agent.skipIfAnswered,
    subscribedEvents: agent.subscribedEvents,
    subscribedSpaceIds: agent.subscribedSpaceIds,
    usage: { today: today.get(agentId) ?? 0, week: week.get(agentId) ?? 0 },
    keys: keys.map((k) => ({
      id: k.id,
      name: k.name,
      prefix: k.prefix,
      scopes: k.scopes,
      expiresAt: k.expiresAt,
      lastUsedAt: k.lastUsedAt,
      revokedAt: k.revokedAt,
      createdAt: k.createdAt,
    })),
    webhooks: hooks.map(presentWebhook),
    connection: AGENT_CONNECTION,
  };
}

export const presentWebhook = (h: typeof agentWebhooks.$inferSelect) => ({
  id: h.id,
  url: h.url,
  events: h.events,
  active: h.active,
  /** Only the end, to recognize it; the full secret is shown once. */
  secretHint: `…${h.secret.slice(-4)}`,
  createdAt: h.createdAt,
});

export async function getAgent(ctx: Ctx, agentId: string) {
  assertAgentAdmin(ctx);
  return presentAgent(ctx, agentId);
}

type AgentProfileInput = {
  displayName?: string;
  avatarUrl?: string | null;
  headline?: string | null;
  bio?: string | null;
  ownerActorId?: string | null;
  description?: string | null;
  model?: string | null;
  systemPrompt?: string | null;
  suggestedQuestions?: string[];
  capabilities?: string[];
  isAssistant?: boolean;
};

async function checkOwner(ctx: Ctx, ownerId: string | null | undefined) {
  if (!ownerId) return;
  const [owner] = await ctx.db
    .select({ kind: actors.kind, status: actors.status })
    .from(actors)
    .where(and(eq(actors.id, ownerId), eq(actors.communityId, ctx.viewer.communityId)));
  if (!owner || owner.kind !== "human" || owner.status !== "active") throw new DomainError("BAD_REQUEST", "The owner must be a person in this community", "OWNER_MUST_PERSON_COMMUNITY");
}

const cleanQuestions = (qs: string[] | undefined) => qs?.map((q) => q.trim()).filter(Boolean).slice(0, 6);

/** Only one agent answers Ask. */
async function claimAssistant(tx: Conn, communityId: string, agentId: string) {
  const others = tx.select({ id: actors.id }).from(actors).where(and(eq(actors.communityId, communityId), ne(actors.id, agentId)));
  await tx.update(agents).set({ isAssistant: false }).where(inArray(agents.actorId, others));
}

export async function createAgent(ctx: Ctx, input: AgentProfileInput & { handle: string; displayName: string; skipIfAnswered?: AgentPolicy["skipIfAnswered"] }) {
  assertAgentAdmin(ctx);
  const ownerActorId = input.ownerActorId === undefined ? ctx.viewer.id : input.ownerActorId;
  await checkOwner(ctx, ownerActorId);
  const id = await ctx.db.transaction(async (tx) => {
    const [actor] = await tx
      .insert(actors)
      .values({
        communityId: ctx.viewer.communityId,
        kind: "agent",
        handle: input.handle,
        displayName: input.displayName,
        avatarUrl: input.avatarUrl ?? null,
        headline: input.headline ?? null,
        bio: input.bio ?? null,
      })
      .onConflictDoNothing()
      .returning();
    if (!actor) throw new DomainError("CONFLICT", "This handle is taken", "HANDLE_TAKEN");
    await tx.insert(agents).values({
      actorId: actor.id,
      ownerActorId,
      description: input.description ?? null,
      model: input.model ?? null,
      systemPrompt: input.systemPrompt ?? null,
      suggestedQuestions: cleanQuestions(input.suggestedQuestions) ?? [],
      capabilities: input.capabilities ?? [],
      isAssistant: input.isAssistant ?? false,
      // New agents do not talk over people unless an admin says so.
      skipIfAnswered: input.skipIfAnswered ?? "any_human",
    });
    if (input.isAssistant) await claimAssistant(tx, ctx.viewer.communityId, actor.id);
    // Like any member: the open spaces and default access groups (read access; writing follows its keys).
    await admitMember(tx, actor);
    await audit(ctx, tx, "agents.create", "actor", actor.id, { handle: input.handle });
    return actor.id;
  });
  return presentAgent(ctx, id);
}

export async function updateAgent(ctx: Ctx, input: AgentProfileInput & { agentId: string; status?: "active" | "deactivated" }) {
  assertAgentAdmin(ctx);
  await loadAgent(ctx, input.agentId);
  if (input.ownerActorId !== undefined) await checkOwner(ctx, input.ownerActorId);
  await ctx.db.transaction(async (tx) => {
    const actorSet = { displayName: input.displayName, avatarUrl: input.avatarUrl, headline: input.headline, bio: input.bio, status: input.status };
    if (Object.values(actorSet).some((v) => v !== undefined)) await tx.update(actors).set(actorSet).where(eq(actors.id, input.agentId));
    const agentSet = {
      ownerActorId: input.ownerActorId,
      description: input.description,
      model: input.model,
      systemPrompt: input.systemPrompt,
      suggestedQuestions: cleanQuestions(input.suggestedQuestions),
      capabilities: input.capabilities,
      isAssistant: input.isAssistant,
    };
    if (Object.values(agentSet).some((v) => v !== undefined)) await tx.update(agents).set(agentSet).where(eq(agents.actorId, input.agentId));
    if (input.isAssistant) await claimAssistant(tx, ctx.viewer.communityId, input.agentId);
    const { agentId, ...changed } = input;
    await audit(ctx, tx, "agents.update", "actor", agentId, { changed: Object.keys(changed).filter((k) => changed[k as keyof typeof changed] !== undefined) });
  });
  return presentAgent(ctx, input.agentId);
}

/** The matrix, approval rules, quota and skip rule. They apply from the agent's next request. */
export async function updateAgentPolicy(
  ctx: Ctx,
  input: {
    agentId: string;
    spacePermissions?: { default: AgentSpaceAction[]; spaces: Record<string, AgentSpaceAction[]> } | null;
    approvalActions?: string[];
    dailyQuota?: number | null;
    skipIfAnswered?: AgentPolicy["skipIfAnswered"];
    subscribedEvents?: string[];
    subscribedSpaceIds?: string[];
  },
) {
  assertAgentAdmin(ctx);
  await loadAgent(ctx, input.agentId);
  if (input.subscribedEvents?.some((e) => !(BROADCAST_WAKEUPS as readonly string[]).includes(e))) throw new DomainError("BAD_REQUEST", "Unknown event type", "UNKNOWN_EVENT_TYPE");
  if (input.spacePermissions || input.subscribedSpaceIds?.length) {
    const ids = [...new Set([...Object.keys(input.spacePermissions?.spaces ?? {}), ...(input.subscribedSpaceIds ?? [])])];
    if (ids.length) {
      const found = await ctx.db
        .select({ id: spaces.id })
        .from(spaces)
        .where(and(inArray(spaces.id, ids), eq(spaces.communityId, ctx.viewer.communityId)));
      if (found.length !== ids.length) throw new DomainError("BAD_REQUEST", "Unknown space in the matrix", "UNKNOWN_SPACE_MATRIX");
    }
  }
  const approvals = input.approvalActions && [...new Set(input.approvalActions)];
  if (approvals?.some((a) => !(APPROVAL_ACTIONS as readonly string[]).includes(a))) throw new DomainError("BAD_REQUEST", "Unknown approval rule", "UNKNOWN_APPROVAL_RULE");
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(agents)
      .set({
        spacePermissions: input.spacePermissions,
        approvalActions: approvals,
        dailyQuota: input.dailyQuota,
        skipIfAnswered: input.skipIfAnswered,
        subscribedEvents: input.subscribedEvents && [...new Set(input.subscribedEvents)],
        subscribedSpaceIds: input.subscribedSpaceIds && [...new Set(input.subscribedSpaceIds)],
      })
      .where(eq(agents.actorId, input.agentId));
    await audit(ctx, tx, "agents.policy", "actor", input.agentId, {
      approvalActions: approvals,
      dailyQuota: input.dailyQuota,
      skipIfAnswered: input.skipIfAnswered,
      matrix: input.spacePermissions === undefined ? undefined : input.spacePermissions !== null,
    });
  });
  return presentAgent(ctx, input.agentId);
}

/** A new API key for the agent; the secret is returned once. Scopes: actions, optionally narrowed to spaces. */
export async function issueAgentKey(ctx: Ctx, input: { agentId: string; name: string; actions: string[]; spaceIds?: string[]; expiresAt?: Date }) {
  assertAgentAdmin(ctx);
  await loadAgent(ctx, input.agentId);
  if (input.spaceIds?.length) {
    const found = await ctx.db
      .select({ id: spaces.id })
      .from(spaces)
      .where(and(inArray(spaces.id, input.spaceIds), eq(spaces.communityId, ctx.viewer.communityId)));
    if (found.length !== new Set(input.spaceIds).size) throw new DomainError("BAD_REQUEST", "Unknown space", "UNKNOWN_SPACE");
  }
  const scopes = { actions: [...new Set(input.actions)], ...(input.spaceIds?.length ? { spaceIds: input.spaceIds } : {}) };
  const secret = await issueApiKey(ctx.db, { actorId: input.agentId, name: input.name, scopes, expiresAt: input.expiresAt });
  const [key] = await ctx.db.select().from(apiKeys).where(eq(apiKeys.prefix, secret.slice(0, 10))).orderBy(desc(apiKeys.createdAt)).limit(1);
  await ctx.db.transaction((tx) => audit(ctx, tx, "agents.keyIssued", "api_key", key!.id, { agentId: input.agentId, scopes }));
  return { id: key!.id, name: key!.name, prefix: key!.prefix, scopes: key!.scopes, expiresAt: key!.expiresAt, secret };
}

export async function revokeAgentKey(ctx: Ctx, input: { agentId: string; keyId: string }) {
  assertAgentAdmin(ctx);
  await loadAgent(ctx, input.agentId);
  await ctx.db.transaction(async (tx) => {
    const [key] = await tx
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiKeys.id, input.keyId), eq(apiKeys.actorId, input.agentId), isNull(apiKeys.revokedAt)))
      .returning();
    if (!key) throw new DomainError("NOT_FOUND", "Key not found", "KEY_NOT_FOUND");
    await audit(ctx, tx, "agents.keyRevoked", "api_key", key.id, { agentId: input.agentId });
  });
  return { ok: true as const };
}

/** The agent's operation log: what it did itself and what it did for someone (from the audit log), newest first. */
export async function agentLog(ctx: Ctx, input: { agentId: string; cursor?: string; limit: number }) {
  assertAgentAdmin(ctx);
  await loadAgent(ctx, input.agentId);
  const rows = await ctx.db
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.communityId, ctx.viewer.communityId),
        or(eq(auditLog.actorId, input.agentId), eq(auditLog.viaAgentId, input.agentId)),
        input.cursor ? lt(auditLog.id, input.cursor) : undefined,
      ),
    )
    .orderBy(desc(auditLog.id))
    .limit(input.limit + 1);
  const items = rows.slice(0, input.limit);
  const people = await loadActorSummaries(ctx, items.map((r) => r.actorId));
  return {
    items: items.map((r) => ({
      id: r.id,
      action: r.action,
      subjectType: r.subjectType,
      subjectId: r.subjectId,
      payload: r.payload,
      actor: r.actorId ? (people.get(r.actorId) ?? null) : null,
      onBehalf: r.actorId !== input.agentId,
      createdAt: r.createdAt,
    })),
    nextCursor: rows.length > input.limit ? items[items.length - 1]!.id : null,
  };
}

// --- "Skip if someone already answered" -------------------------------------------------------------

/**
 * Enforced on every top-level comment an agent writes on a post (replies in a thread are a conversation, not an
 * answer): with the rule on, an agent does not answer a post that a person (any person but its author, or staff)
 * already answered, or that has an accepted answer. Throws CONFLICT, which workflows log as skipped.
 */
export async function assertAgentMayAnswer(ctx: Ctx, post: { id: string; authorId: string; spaceId: string; acceptedCommentId: string | null }) {
  const rule = ctx.viewer.kind === "agent" ? (ctx.viewer.agent?.skipIfAnswered ?? "off") : "off";
  if (rule === "off") return;
  if (rule === "accepted") {
    if (post.acceptedCommentId) throw new DomainError("CONFLICT", "This post already has an accepted answer; the agent skipped it", "POST_ALREADY_HAS_ACCEPTED_ANSWER_AGENT");
    return;
  }
  const humans = await ctx.db
    .select({ id: actors.id, role: actors.role, spaceRole: spaceMembers.role })
    .from(comments)
    .innerJoin(actors, eq(actors.id, comments.authorId))
    .leftJoin(spaceMembers, and(eq(spaceMembers.spaceId, post.spaceId), eq(spaceMembers.actorId, actors.id)))
    .where(and(eq(comments.postId, post.id), eq(comments.status, "published"), isNull(comments.deletedAt), eq(actors.kind, "human"), ne(comments.authorId, post.authorId)));
  const answered =
    rule === "any_human" ? humans.length > 0 : humans.some((h) => h.role !== "member" || h.spaceRole === "admin" || h.spaceRole === "moderator");
  if (answered) {
    throw rule === "staff"
      ? new DomainError("CONFLICT", "Staff already answered this post; the agent skipped it", "STAFF_ALREADY_ANSWERED_AGENT_SKIPPED")
      : new DomainError("CONFLICT", "Someone already answered this post; the agent skipped it", "SOMEONE_ALREADY_ANSWERED_AGENT_SKIPPED");
  }
}

// --- Agent DMs that wait for a person ----------------------------------------------------------------

/** Whether this agent's DM to a member who has not written to it needs a person's approval. */
export const agentDmNeedsApproval = (ctx: Ctx) => ctx.viewer.kind === "agent" && !!ctx.viewer.agent?.approvalActions.includes("chat.dm");

/**
 * An approval card for an agent DM: the agent's approval rules name `chat.dm`, or it would go to several members
 * at once. Admins and moderators send it (as written or edited) or dismiss it.
 */
export async function requestAgentDm(ctx: Ctx, input: { recipientIds: string[]; text: string; reason?: string | null; workflowId?: string | null }) {
  if (ctx.viewer.kind !== "agent") throw new DomainError("FORBIDDEN", "Only agents ask for approval to send a DM", "AGENTS_ASK_APPROVAL_SEND_DM");
  const ids = [...new Set(input.recipientIds)].filter((id) => id !== ctx.viewer.id);
  if (ids.length === 0) throw new DomainError("BAD_REQUEST", "Name at least one member", "NAME_LEAST_MEMBER");
  const found = await ctx.db
    .select({ id: actors.id })
    .from(actors)
    .where(and(inArray(actors.id, ids), eq(actors.communityId, ctx.viewer.communityId), eq(actors.kind, "human"), eq(actors.status, "active")));
  if (found.length === 0) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  const text = input.text.trim();
  if (!text) throw new DomainError("BAD_REQUEST", "The message is empty", "MESSAGE_EMPTY");
  const row = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(agentDmRequests)
      .values({ communityId: ctx.viewer.communityId, agentId: ctx.viewer.id, recipientIds: found.map((f) => f.id), text, reason: input.reason ?? null, workflowId: input.workflowId ?? null })
      .returning();
    await audit(ctx, tx, "agents.dmRequested", "agent_dm_request", row!.id, { recipients: found.length });
    const staff = await tx
      .select({ id: actors.id })
      .from(actors)
      .where(and(eq(actors.communityId, ctx.viewer.communityId), eq(actors.kind, "human"), inArray(actors.role, ["admin", "moderator"]), eq(actors.status, "active")));
    await notify(tx, { recipientIds: staff.map((s) => s.id), actorId: ctx.viewer.id, type: "agent.dm_requested", subjectType: "agent_dm_request", subjectId: row!.id, data: { recipients: found.length } });
    return row!;
  });
  return (await presentDmRequests(ctx, [row]))[0]!;
}

async function presentDmRequests(ctx: Ctx, rows: (typeof agentDmRequests.$inferSelect)[]) {
  const people = await loadActorSummaries(ctx, rows.flatMap((r) => [r.agentId, r.decidedById, ...r.recipientIds.slice(0, 5)]));
  return rows.map((r) => ({
    id: r.id,
    agent: people.get(r.agentId)!,
    recipients: r.recipientIds.slice(0, 5).flatMap((id) => (people.has(id) ? [people.get(id)!] : [])),
    recipientCount: r.recipientIds.length,
    text: r.text,
    reason: r.reason,
    workflowId: r.workflowId,
    status: r.status,
    decidedBy: r.decidedById ? (people.get(r.decidedById) ?? null) : null,
    decidedAt: r.decidedAt,
    result: r.result,
    createdAt: r.createdAt,
  }));
}

async function pendingApprovalCount(ctx: Ctx) {
  const [row] = await ctx.db
    .select({ n: count() })
    .from(agentDmRequests)
    .where(and(eq(agentDmRequests.communityId, ctx.viewer.communityId), eq(agentDmRequests.status, "pending")));
  return row?.n ?? 0;
}

export async function listAgentDmRequests(ctx: Ctx, input: { status: "pending" | "sent" | "dismissed"; cursor?: string; limit: number }) {
  assertAgentStaff(ctx);
  const rows = await ctx.db
    .select()
    .from(agentDmRequests)
    .where(and(eq(agentDmRequests.communityId, ctx.viewer.communityId), eq(agentDmRequests.status, input.status), input.cursor ? lt(agentDmRequests.id, input.cursor) : undefined))
    .orderBy(desc(agentDmRequests.id))
    .limit(input.limit + 1);
  const items = rows.slice(0, input.limit);
  return { items: await presentDmRequests(ctx, items), nextCursor: rows.length > input.limit ? items[items.length - 1]!.id : null };
}

/**
 * Send (as written, or with the person's edit) or dismiss. Sending writes the DM as the agent to each member;
 * members who refuse it (a block, DMs off, agents may not message them first) are skipped.
 */
export async function decideAgentDmRequest(
  ctx: Ctx,
  input: { requestId: string; decision: "send" | "dismiss"; text?: string },
  send: (agentCtx: Ctx, recipientId: string, text: string) => Promise<void>,
) {
  assertAgentStaff(ctx);
  const [request] = await ctx.db
    .select()
    .from(agentDmRequests)
    .where(and(eq(agentDmRequests.id, input.requestId), eq(agentDmRequests.communityId, ctx.viewer.communityId)));
  if (!request) throw new DomainError("NOT_FOUND", "Approval card not found", "APPROVAL_CARD_NOT_FOUND");
  if (request.status !== "pending") throw new DomainError("CONFLICT", "This card was already decided", "CARD_WAS_ALREADY_DECIDED");
  const text = input.text?.trim() || request.text;
  let result: { sent: number; skipped: number } | null = null;
  if (input.decision === "send") {
    const viewer = await agentViewer(ctx.db, request.agentId, ["chat.write", "chat.read"]);
    if (!viewer) throw new DomainError("BAD_REQUEST", "The agent is deactivated", "AGENT_DEACTIVATED");
    // A person approved it: the agent's own approval rule is satisfied for these messages.
    const agentCtx: Ctx = { ...ctx, viewer: { ...viewer, agent: viewer.agent && { ...viewer.agent, approvalActions: viewer.agent.approvalActions.filter((a) => a !== "chat.dm") } } };
    result = { sent: 0, skipped: 0 };
    for (const id of request.recipientIds) {
      try {
        await send(agentCtx, id, text);
        result.sent++;
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        result.skipped++;
      }
    }
  }
  const [row] = await ctx.db.transaction(async (tx) => {
    const updated = await tx
      .update(agentDmRequests)
      .set({ status: input.decision === "send" ? "sent" : "dismissed", decidedById: ctx.viewer.id, decidedAt: new Date(), result, text })
      .where(eq(agentDmRequests.id, request.id))
      .returning();
    await audit(ctx, tx, input.decision === "send" ? "agents.dmApproved" : "agents.dmDismissed", "agent_dm_request", request.id, { agentId: request.agentId, ...(result ?? {}) });
    return updated;
  });
  return (await presentDmRequests(ctx, [row!]))[0]!;
}

// --- Analytics ---------------------------------------------------------------------------------------

const rate = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 1000 : null);

/**
 * Per agent over the last `days`: answers given (in Ask conversations and as top-level comments on posts),
 * 👍 / 👎 on answers and the helpful rate, conversations and the hand-off rate, writes (audit log) and the
 * estimated time saved (`MINUTES_SAVED_PER_ANSWER` per answer that was not rated 👎 and not handed to a person).
 */
export async function agentAnalytics(ctx: Ctx, input: { days: number; agentId?: string }) {
  assertAgentAdmin(ctx);
  const since = new Date(Date.now() - input.days * 86_400_000);
  const agentRows = await ctx.db
    .select({ id: actors.id })
    .from(agents)
    .innerJoin(actors, eq(actors.id, agents.actorId))
    .where(and(eq(actors.communityId, ctx.viewer.communityId), input.agentId ? eq(actors.id, input.agentId) : undefined));
  const ids = agentRows.map((a) => a.id);
  if (input.agentId && ids.length === 0) throw new DomainError("NOT_FOUND", "Agent not found", "AGENT_NOT_FOUND");
  if (ids.length === 0) return { days: input.days, minutesPerAnswer: MINUTES_SAVED_PER_ANSWER, items: [], totals: emptyStats(), daily: [] };

  const answerRows = await ctx.db
    .select({
      agentId: assistantConversations.agentId,
      helpful: assistantMessages.helpful,
      handedOff: isNotNull(assistantConversations.handedOffAt),
      day: sql<string>`to_char(${assistantMessages.createdAt} at time zone 'utc', 'YYYY-MM-DD')`,
    })
    .from(assistantMessages)
    .innerJoin(assistantConversations, eq(assistantConversations.id, assistantMessages.conversationId))
    .where(and(inArray(assistantConversations.agentId, ids), eq(assistantMessages.role, "agent"), gte(assistantMessages.createdAt, since)));
  const commentRows = await ctx.db
    .select({ agentId: comments.authorId, day: sql<string>`to_char(${comments.createdAt} at time zone 'utc', 'YYYY-MM-DD')` })
    .from(comments)
    .where(and(inArray(comments.authorId, ids), isNull(comments.parentId), eq(comments.status, "published"), isNull(comments.deletedAt), gte(comments.createdAt, since)));
  const convRows = await ctx.db
    .select({ agentId: assistantConversations.agentId, handedOff: isNotNull(assistantConversations.handedOffAt) })
    .from(assistantConversations)
    .where(and(inArray(assistantConversations.agentId, ids), gte(assistantConversations.createdAt, since)));
  const writes = await actionCounts(ctx.db, ids, since);
  const people = await loadActorSummaries(ctx, ids);

  const statsFor = (agentId: string | null) => {
    const mine = <T extends { agentId: string }>(rows: T[]) => (agentId ? rows.filter((r) => r.agentId === agentId) : rows);
    const answers = mine(answerRows);
    const commentsBy = mine(commentRows);
    const convs = mine(convRows);
    const helpful = answers.filter((a) => a.helpful === true).length;
    const unhelpful = answers.filter((a) => a.helpful === false).length;
    const resolved = answers.filter((a) => a.helpful !== false && !a.handedOff).length + commentsBy.length;
    const handoffs = convs.filter((c) => c.handedOff).length;
    return {
      answers: answers.length + commentsBy.length,
      conversationAnswers: answers.length,
      commentAnswers: commentsBy.length,
      helpful,
      unhelpful,
      helpfulRate: rate(helpful, helpful + unhelpful),
      conversations: convs.length,
      handoffs,
      handoffRate: rate(handoffs, convs.length),
      actions: agentId ? (writes.get(agentId) ?? 0) : [...writes.values()].reduce((a, b) => a + b, 0),
      minutesSaved: resolved * MINUTES_SAVED_PER_ANSWER,
    };
  };
  const byDay = new Map<string, number>();
  for (const r of [...answerRows, ...commentRows]) byDay.set(r.day, (byDay.get(r.day) ?? 0) + 1);
  return {
    days: input.days,
    minutesPerAnswer: MINUTES_SAVED_PER_ANSWER,
    items: ids.map((id) => ({ agent: people.get(id)!, ...statsFor(id) })),
    totals: statsFor(null),
    daily: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, answers]) => ({ day, answers })),
  };
}

function emptyStats() {
  return { answers: 0, conversationAnswers: 0, commentAnswers: 0, helpful: 0, unhelpful: 0, helpfulRate: null, conversations: 0, handoffs: 0, handoffRate: null, actions: 0, minutesSaved: 0 };
}

/** Whether a member may mark answers on a post: its author (a person) or someone who moderates its space. */
export async function mayAcceptAnswer(ctx: Ctx, post: { authorId: string; spaceId: string }) {
  if (ctx.viewer.kind !== "human") return false;
  return post.authorId === ctx.viewer.id || (await moderatesSpace(ctx, post.spaceId));
}

