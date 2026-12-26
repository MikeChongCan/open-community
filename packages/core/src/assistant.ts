import { and, asc, desc, eq, inArray, lt, or } from "drizzle-orm";
import { schema } from "@terminus/db";
import { translate } from "@terminus/i18n/server";
import { loadActorSummaries } from "./actors";
import { viewerLanguage } from "./email-language";
import { audit, notify } from "./audit";
import { DomainError, type Ctx } from "./context";
import { isStaff, viewableSpaceIds } from "./permissions";
import { ask } from "./search";

const { actors, agents, assistantConversations, assistantMessages } = schema;
type Conversation = typeof assistantConversations.$inferSelect;
type Message = typeof assistantMessages.$inferSelect;

/**
 * Ask conversations (issue #17): the members' single entry to the community agent. Answers come from
 * `ask` with the member's own permissions, so they cite only what the member can open. When an answer does not
 * help, the member hands the conversation to the agent's owner ("Not helpful? Hand it to the owner"): the agent
 * stops answering and members see "Handed to a person". In the AI inbox, admins, moderators and the owner read
 * conversations, take one over (members see "AI paused" and the person answers) and hand it back to the agent.
 */

const NO_SOURCES = /* i18n */ { id: "Nothing relevant was found in the community yet. If you need to, tap \"Not helpful? Hand it to the owner\" to have a person answer.", comment: "The community agent's reply when it finds nothing" };
const SOURCES_ONLY = /* i18n */ { id: "Here is the most relevant content in the community:", comment: "The community agent's reply when it can only list sources" };

/** The agent behind Ask: the one admins marked, else the built-in guide agent. */
export async function assistantAgent(ctx: Ctx) {
  const rows = await ctx.db
    .select({ actor: actors, agent: agents })
    .from(agents)
    .innerJoin(actors, eq(actors.id, agents.actorId))
    .where(and(eq(actors.communityId, ctx.viewer.communityId), eq(actors.status, "active"), or(eq(agents.isAssistant, true), eq(agents.isBuiltin, true))))
    .orderBy(desc(agents.isAssistant), asc(actors.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

/** What the sidebar shows: the agent's name, bio and suggested questions, and who answers when it cannot. */
export async function getAssistant(ctx: Ctx) {
  const found = await assistantAgent(ctx);
  if (!found) throw new DomainError("NOT_FOUND", "This community has no agent answering questions", "COMMUNITY_HAS_NO_AGENT_ANSWERING_QUESTIONS");
  const people = await loadActorSummaries(ctx, [found.actor.id, found.agent.ownerActorId]);
  return {
    agent: people.get(found.actor.id)!,
    bio: found.actor.bio,
    description: found.agent.description,
    suggestedQuestions: found.agent.suggestedQuestions,
    owner: found.agent.ownerActorId ? (people.get(found.agent.ownerActorId) ?? null) : null,
  };
}

function assertMember(ctx: Ctx) {
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "Conversations with the community agent are for members", "CONVERSATIONS_COMMUNITY_AGENT_MEMBERS");
}

async function loadConversation(ctx: Ctx, conversationId: string) {
  const [row] = await ctx.db
    .select({ conversation: assistantConversations, ownerId: agents.ownerActorId })
    .from(assistantConversations)
    .leftJoin(agents, eq(agents.actorId, assistantConversations.agentId))
    .where(and(eq(assistantConversations.id, conversationId), eq(assistantConversations.communityId, ctx.viewer.communityId)));
  if (!row) throw new DomainError("NOT_FOUND", "Conversation not found", "CONVERSATION_NOT_FOUND");
  const role = conversationRole(ctx, row.conversation, row.ownerId);
  if (!role) throw new DomainError("NOT_FOUND", "Conversation not found", "CONVERSATION_NOT_FOUND");
  return { conversation: row.conversation, ownerId: row.ownerId, role };
}

/** The member it belongs to; a person who handles it (admins, moderators, the agent's owner); or the agent itself. */
function conversationRole(ctx: Ctx, c: Conversation, ownerId: string | null) {
  if (c.memberId === ctx.viewer.id) return "member" as const;
  if (ctx.viewer.kind === "human" && (isStaff(ctx) || ownerId === ctx.viewer.id)) return "handler" as const;
  if (ctx.viewer.kind === "agent" && c.agentId === ctx.viewer.id) return "agent" as const;
  return null;
}

async function present(ctx: Ctx, rows: Conversation[], opts: { messages?: Message[] } = {}) {
  const last = rows.length
    ? await ctx.db
        .selectDistinctOn([assistantMessages.conversationId], { conversationId: assistantMessages.conversationId, text: assistantMessages.text, role: assistantMessages.role })
        .from(assistantMessages)
        .where(inArray(assistantMessages.conversationId, rows.map((r) => r.id)))
        .orderBy(assistantMessages.conversationId, desc(assistantMessages.id))
    : [];
  const lastMap = new Map(last.map((l) => [l.conversationId, l]));
  const messages = opts.messages ?? [];
  const people = await loadActorSummaries(ctx, [...rows.flatMap((r) => [r.agentId, r.memberId, r.takenOverById]), ...messages.map((m) => m.authorId)]);
  // Citations were chosen with the member's permissions: anyone else reading the conversation sees only those they could open too.
  const own = rows.every((r) => r.memberId === ctx.viewer.id);
  const readable = own ? null : await viewableSpaceIds(ctx, messages.flatMap((m) => m.citations.map((c) => c.spaceId).filter((id): id is string => !!id)));
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    agent: people.get(r.agentId)!,
    member: people.get(r.memberId)!,
    takenOverBy: r.takenOverById ? (people.get(r.takenOverById) ?? null) : null,
    handedOffAt: r.handedOffAt,
    handoffNote: r.handoffNote,
    lastMessage: lastMap.get(r.id) ? { role: lastMap.get(r.id)!.role, excerpt: lastMap.get(r.id)!.text.slice(0, 140) } : null,
    lastMessageAt: r.lastMessageAt,
    createdAt: r.createdAt,
    messages: messages
      .filter((m) => m.conversationId === r.id)
      .map((m) => ({
        id: m.id,
        role: m.role,
        author: people.get(m.authorId)!,
        text: m.text,
        citations: readable ? m.citations.filter((c) => !c.spaceId || readable.has(c.spaceId)) : m.citations,
        generated: m.generated,
        helpful: m.helpful,
        createdAt: m.createdAt,
      })),
  }));
}

async function presentOne(ctx: Ctx, conversationId: string) {
  const [c] = await ctx.db.select().from(assistantConversations).where(eq(assistantConversations.id, conversationId));
  const messages = await ctx.db.select().from(assistantMessages).where(eq(assistantMessages.conversationId, conversationId)).orderBy(asc(assistantMessages.id));
  return (await present(ctx, [c!], { messages }))[0]!;
}

export async function listMyAssistantConversations(ctx: Ctx, input: { cursor?: string; limit: number }) {
  assertMember(ctx);
  const rows = await ctx.db
    .select()
    .from(assistantConversations)
    .where(and(eq(assistantConversations.memberId, ctx.viewer.id), input.cursor ? lt(assistantConversations.id, input.cursor) : undefined))
    .orderBy(desc(assistantConversations.id))
    .limit(input.limit + 1);
  const items = rows.slice(0, input.limit);
  return { items: await present(ctx, items), nextCursor: rows.length > input.limit ? items[items.length - 1]!.id : null };
}

export async function getAssistantConversation(ctx: Ctx, conversationId: string) {
  await loadConversation(ctx, conversationId);
  return presentOne(ctx, conversationId);
}

/** The agent's answer to the member's question, from what the member may see; stored as the agent's message. */
async function answer(ctx: Ctx, conversation: Conversation, question: string) {
  const result = await ask(ctx, { q: question.length >= 2 ? question : `${question}？` });
  const text = result.answer ?? translate(await viewerLanguage(ctx), result.citations.length ? SOURCES_ONLY : NO_SOURCES);
  // The answer is the agent's: audited as it, so it shows in the agent's operation log.
  const agentCtx: Ctx = { ...ctx, viewer: { id: conversation.agentId, communityId: conversation.communityId, kind: "agent", role: "member" } };
  await ctx.db.transaction(async (tx) => {
    const [m] = await tx
      .insert(assistantMessages)
      .values({ conversationId: conversation.id, role: "agent", authorId: conversation.agentId, text, citations: result.citations, generated: result.generated })
      .returning();
    await tx.update(assistantConversations).set({ lastMessageAt: m!.createdAt }).where(eq(assistantConversations.id, conversation.id));
    await audit(agentCtx, tx, "assistant.answer", "assistant_message", m!.id, { conversationId: conversation.id, sources: result.citations.length, generated: result.generated });
  });
}

/** "New conversation": a new conversation with the community agent, starting with a question it answers right away. */
export async function startAssistantConversation(ctx: Ctx, input: { question: string }) {
  assertMember(ctx);
  const found = await assistantAgent(ctx);
  if (!found) throw new DomainError("NOT_FOUND", "This community has no agent answering questions", "COMMUNITY_HAS_NO_AGENT_ANSWERING_QUESTIONS");
  const question = input.question.trim();
  if (!question) throw new DomainError("BAD_REQUEST", "Ask a question", "ASK_A_QUESTION");
  const conversation = await ctx.db.transaction(async (tx) => {
    const [c] = await tx
      .insert(assistantConversations)
      .values({ communityId: ctx.viewer.communityId, agentId: found.actor.id, memberId: ctx.viewer.id, title: question.slice(0, 60) })
      .returning();
    const [m] = await tx.insert(assistantMessages).values({ conversationId: c!.id, role: "member", authorId: ctx.viewer.id, text: question }).returning();
    await audit(ctx, tx, "assistant.message", "assistant_message", m!.id, { conversationId: c!.id, agentId: found.actor.id, status: "ai" });
    return c!;
  });
  await answer(ctx, conversation, question);
  return presentOne(ctx, conversation.id);
}

/**
 * A message in a conversation. The member's: answered by the agent while it is `ai`, otherwise it waits for the
 * person handling it. A handler's: only after taking it over. The agent's (an external agent with its key): only
 * while it is `ai`.
 */
export async function sendAssistantMessage(ctx: Ctx, input: { conversationId: string; text: string }) {
  const { conversation, ownerId, role } = await loadConversation(ctx, input.conversationId);
  const text = input.text.trim();
  if (!text) throw new DomainError("BAD_REQUEST", "The message is empty", "MESSAGE_EMPTY");
  if (role === "handler" && (conversation.status !== "human" || conversation.takenOverById !== ctx.viewer.id)) {
    throw new DomainError("CONFLICT", "Take the conversation over before replying", "TAKE_CONVERSATION_OVER_BEFORE_REPLYING");
  }
  if (role === "agent" && conversation.status !== "ai") throw new DomainError("CONFLICT", "A person is handling this conversation", "PERSON_HANDLING_CONVERSATION");
  await ctx.db.transaction(async (tx) => {
    const [m] = await tx
      .insert(assistantMessages)
      .values({ conversationId: conversation.id, role: role === "member" ? "member" : role === "agent" ? "agent" : "human", authorId: ctx.viewer.id, text })
      .returning();
    await tx.update(assistantConversations).set({ lastMessageAt: m!.createdAt }).where(eq(assistantConversations.id, conversation.id));
    await audit(ctx, tx, role === "agent" ? "assistant.answer" : "assistant.message", "assistant_message", m!.id, { conversationId: conversation.id, agentId: conversation.agentId, status: conversation.status });
    const base = { actorId: ctx.viewer.id, type: "assistant.replied", subjectType: "assistant_conversation", subjectId: conversation.id, data: { excerpt: text.slice(0, 140) } };
    if (role === "member" && conversation.status !== "ai") await notify(tx, { ...base, recipientIds: [conversation.takenOverById ?? ownerId].filter((id): id is string => !!id) });
    if (role !== "member") await notify(tx, { ...base, recipientIds: [conversation.memberId] });
  });
  if (role === "member" && conversation.status === "ai") await answer(ctx, conversation, text);
  return presentOne(ctx, conversation.id);
}

/** 👍 / 👎 on one of the agent's answers (null takes it back): the member whose conversation it is. */
export async function rateAssistantAnswer(ctx: Ctx, input: { messageId: string; helpful: boolean | null }) {
  const [m] = await ctx.db.select().from(assistantMessages).where(eq(assistantMessages.id, input.messageId));
  if (!m) throw new DomainError("NOT_FOUND", "Message not found", "MESSAGE_NOT_FOUND");
  const { role } = await loadConversation(ctx, m.conversationId);
  if (role !== "member") throw new DomainError("FORBIDDEN", "Only the member who asked rates the answer", "MEMBER_WHO_ASKED_RATES_ANSWER");
  if (m.role !== "agent") throw new DomainError("BAD_REQUEST", "Only the agent's answers are rated", "AGENTS_ANSWERS_RATED");
  await ctx.db.update(assistantMessages).set({ helpful: input.helpful }).where(eq(assistantMessages.id, m.id));
  return { messageId: m.id, helpful: input.helpful };
}

/** "Not helpful? Hand it to the owner": the agent stops answering; its owner (or, without one, the human admins) hears about it. */
export async function handOffAssistantConversation(ctx: Ctx, input: { conversationId: string; note?: string | null }) {
  const { conversation, ownerId, role } = await loadConversation(ctx, input.conversationId);
  if (role !== "member") throw new DomainError("FORBIDDEN", "Only the member hands the conversation to a person", "MEMBER_HANDS_CONVERSATION_PERSON");
  if (conversation.status !== "ai") return presentOne(ctx, conversation.id);
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(assistantConversations)
      .set({ status: "handed_off", handedOffAt: new Date(), handoffNote: input.note?.trim() || null })
      .where(eq(assistantConversations.id, conversation.id));
    await audit(ctx, tx, "assistant.handoff", "assistant_conversation", conversation.id, { agentId: conversation.agentId });
    const admins = ownerId
      ? [ownerId]
      : (
          await tx
            .select({ id: actors.id })
            .from(actors)
            .where(and(eq(actors.communityId, ctx.viewer.communityId), eq(actors.kind, "human"), eq(actors.role, "admin"), eq(actors.status, "active")))
        ).map((a) => a.id);
    await notify(tx, {
      recipientIds: admins,
      actorId: ctx.viewer.id,
      type: "assistant.handoff",
      subjectType: "assistant_conversation",
      subjectId: conversation.id,
      data: { title: conversation.title, note: input.note ?? null },
    });
  });
  return presentOne(ctx, conversation.id);
}

async function setHandling(ctx: Ctx, conversationId: string, takeOver: boolean) {
  const { conversation, role } = await loadConversation(ctx, conversationId);
  if (role !== "handler") throw new DomainError("FORBIDDEN", "Only admins, moderators and the agent's owner handle conversations", "ADMINS_MODERATORS_AGENTS_OWNER_HANDLE_CONVERSATIONS");
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(assistantConversations)
      .set(takeOver ? { status: "human", takenOverById: ctx.viewer.id } : { status: "ai", takenOverById: null })
      .where(eq(assistantConversations.id, conversation.id));
    await audit(ctx, tx, takeOver ? "assistant.takeover" : "assistant.handback", "assistant_conversation", conversation.id, { agentId: conversation.agentId });
  });
  return presentOne(ctx, conversation.id);
}

/** A person takes the conversation over: the agent pauses ("AI paused") and they answer. */
export const takeOverAssistantConversation = (ctx: Ctx, conversationId: string) => setHandling(ctx, conversationId, true);
/** Back to the agent. */
export const handBackAssistantConversation = (ctx: Ctx, conversationId: string) => setHandling(ctx, conversationId, false);

/**
 * The AI inbox: conversations with the community's agents, newest activity first; hand-offs waiting for a
 * person by default. Admins and moderators see all; an agent's owner sees that agent's.
 */
export async function assistantInbox(ctx: Ctx, input: { status: "handed_off" | "human" | "ai" | "all"; agentId?: string; cursor?: string; limit: number }) {
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "The AI inbox is for people", "AI_INBOX_PEOPLE");
  let agentIds: string[] | null = null;
  if (!isStaff(ctx)) {
    const owned = await ctx.db.select({ id: agents.actorId }).from(agents).where(eq(agents.ownerActorId, ctx.viewer.id));
    agentIds = owned.map((o) => o.id);
    if (agentIds.length === 0) throw new DomainError("FORBIDDEN", "Only admins, moderators and agent owners read the AI inbox", "ADMINS_MODERATORS_AGENT_OWNERS_READ_AI");
  }
  const rows = await ctx.db
    .select()
    .from(assistantConversations)
    .where(
      and(
        eq(assistantConversations.communityId, ctx.viewer.communityId),
        input.status === "all" ? undefined : eq(assistantConversations.status, input.status),
        agentIds ? inArray(assistantConversations.agentId, agentIds) : undefined,
        input.agentId ? eq(assistantConversations.agentId, input.agentId) : undefined,
        input.cursor ? lt(assistantConversations.id, input.cursor) : undefined,
      ),
    )
    .orderBy(desc(assistantConversations.id))
    .limit(input.limit + 1);
  const items = rows.slice(0, input.limit);
  return { items: await present(ctx, items), nextCursor: rows.length > input.limit ? items[items.length - 1]!.id : null };
}
