import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, eq, inArray } from "drizzle-orm";
import {
  admitMember,
  agentEventHandlers,
  drainOutboxUntilEmpty,
  issueApiKey,
  localEmbedder,
  MAX_DELIVERY_ATTEMPTS,
  MINUTES_SAVED_PER_ANSWER,
  mergeEventHandlers,
  runEventEndedWorkflows,
  verifyWebhookSignature,
  workflowEventHandlers,
  type EventHandlers,
} from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";
import { translate } from "@terminus/i18n/server";

/** Server text as members of the test community read it (its default language, zh-CN), whatever the catalogs hold. */
const zh = (id: string, values?: Record<string, unknown>) => translate("zh-CN", { id }, values);

/**
 * Agents as operators (#17): admin-only management (profiles, keys, matrix, approval rules, quotas, webhooks,
 * the operation log), wake-ups (signed webhooks with retries and a delivery log, the SSE stream), "问知了"
 * conversations with hand-off and takeover, analytics counts, "skip if answered", and workflows.
 */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const embedder = localEmbedder();
const app = createApp(db, [], { ai: { embedder, llm: null } });
let s: Awaited<ReturnType<typeof seed>>;
let admin: string;
let n = 0;

async function call(key: string, method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://test/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
}

const doc = (text: string, mentions: string[] = []) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text }, ...mentions.map((id) => ({ type: "mention", attrs: { id } }))] }],
});

async function member(name: string, role: "admin" | "moderator" | "member" = "member") {
  const handle = `${name.toLowerCase()}${n++}`;
  const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle, displayName: name, role }).returning();
  await db.insert(schema.spaceMembers).values({ spaceId: s.spaces.general.id, actorId: actor!.id });
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

/** An agent created through the admin API, in General, with a key. */
async function agent(name: string, opts: { actions?: string[]; policy?: Record<string, unknown>; profile?: Record<string, unknown> } = {}) {
  const created = await call(admin, "POST", "/agents", { handle: `${name.toLowerCase()}${n++}`, displayName: name, skipIfAnswered: "off", ...opts.profile });
  expect(created.status).toBe(200);
  const id = created.json.id as string;
  await db.insert(schema.spaceMembers).values({ spaceId: s.spaces.general.id, actorId: id }).onConflictDoNothing();
  if (opts.policy) expect((await call(admin, "PUT", `/agents/${id}/policy`, opts.policy)).status).toBe(200);
  const key = await call(admin, "POST", `/agents/${id}/keys`, { name: "k", actions: opts.actions ?? ["posts.read", "spaces.read", "comments.create", "chat.read", "chat.write"] });
  expect(key.status).toBe(200);
  return { id, key: key.json.secret as string, keyId: key.json.id as string };
}

async function post(key: string, text: string, spaceId = s.spaces.general.id, mentions: string[] = []) {
  const res = await call(key, "POST", `/spaces/${spaceId}/posts`, { title: text.slice(0, 20), body: doc(text, mentions) });
  expect(res.status).toBe(200);
  return res.json;
}

const comment = (key: string, postId: string, text: string, parentId?: string) => call(key, "POST", `/posts/${postId}/comments`, { body: doc(text), parentId });

// The worker, for this community only (test files share one outbox).
const requests: { url: string; headers: Headers; body: string }[] = [];
let respond: (n: number) => Response = () => new Response("ok");
const fakeFetch = async (url: string, init: RequestInit) => {
  requests.push({ url, headers: new Headers(init.headers), body: String(init.body) });
  return respond(requests.length);
};
const scoped = (handlers: EventHandlers): EventHandlers =>
  Object.fromEntries(Object.entries(handlers).map(([type, list]) => [type, list.map((h) => (e: any, d: any) => (e.communityId === s.communityId ? h(e, d) : undefined))]));
let handlers: EventHandlers;
async function drain() {
  await drainOutboxUntilEmpty(db, handlers);
}

beforeAll(async () => {
  s = await seed(db, `agents-${Date.now()}`);
  admin = s.keys.admin;
  handlers = scoped(mergeEventHandlers(agentEventHandlers({ fetch: fakeFetch }), workflowEventHandlers({ ai: { embedder, llm: null } })));
  // Earlier test files can leave a lot in the shared outbox.
  await drain();
}, 120_000);

test("managing agents is for human admins: profiles, keys, the operation log", async () => {
  const mod = await member("Mod", "moderator");
  for (const key of [s.keys.member, mod.key]) {
    expect((await call(key, "GET", "/agents")).status).toBe(403);
    expect((await call(key, "POST", "/agents", { handle: "x-agent", displayName: "X" })).status).toBe(403);
  }
  // Not even an agent with a catch-all key.
  const wild = await issueApiKey(db, { actorId: s.actors.agent.id, name: "wild", scopes: { actions: ["*"] } });
  expect((await call(wild, "GET", "/agents")).status).toBe(403);
  expect((await call(wild, "GET", `/agents/${s.actors.agent.id}/log`)).status).toBe(403);

  const created = await call(admin, "POST", "/agents", {
    handle: `helper${n++}`,
    displayName: "小助",
    bio: "回答新人问题",
    description: "社区问答",
    systemPrompt: "简洁回答",
    suggestedQuestions: ["怎么发帖？", "  ", "活动在哪里？"],
  });
  expect(created.status).toBe(200);
  expect(created.json).toMatchObject({ displayName: "小助", bio: "回答新人问题", suggestedQuestions: ["怎么发帖？", "活动在哪里？"], skipIfAnswered: "any_human", status: "active" });
  expect(created.json.owner.id).toBe(s.actors.admin.id);
  expect(created.json.connection.mcpPath).toBe("/mcp");
  const id = created.json.id;
  expect((await call(admin, "POST", "/agents", { handle: created.json.handle, displayName: "dup" })).status).toBe(409);

  const updated = await call(admin, "PATCH", `/agents/${id}`, { headline: "问答 Agent", ownerActorId: mod.id });
  expect(updated.json).toMatchObject({ headline: "问答 Agent", owner: { id: mod.id } });
  // Owners are people.
  expect((await call(admin, "PATCH", `/agents/${id}`, { ownerActorId: s.actors.agent.id })).status).toBe(400);

  const key = await call(admin, "POST", `/agents/${id}/keys`, { name: "ops", actions: ["posts.read", "spaces.read"] });
  expect(key.json.secret).toStartWith("tk_");
  const me = await call(key.json.secret, "GET", "/me");
  expect(me.json).toMatchObject({ id, kind: "agent" });
  const detail = await call(admin, "GET", `/agents/${id}`);
  expect(detail.json.keys[0]).toMatchObject({ id: key.json.id, name: "ops", revokedAt: null });
  expect(JSON.stringify(detail.json)).not.toContain(key.json.secret);
  const list = await call(admin, "GET", "/agents");
  expect(list.json.items.find((a: any) => a.id === id)).toMatchObject({ keyCount: 1, scopes: ["posts.read", "spaces.read"] });

  expect((await call(admin, "DELETE", `/agents/${id}/keys/${key.json.id}`)).status).toBe(200);
  expect((await call(key.json.secret, "GET", "/me")).status).toBe(401);

  const log = await call(admin, "GET", `/agents/${id}/log`);
  expect(log.status).toBe(200);
  // Pausing it turns its keys off too.
  await call(admin, "PATCH", `/agents/${id}`, { status: "deactivated" });
  const other = await call(admin, "POST", `/agents/${id}/keys`, { name: "again", actions: ["posts.read"] });
  expect((await call(other.json.secret, "GET", "/me")).status).toBe(401);
});

test("the space × action matrix narrows what an agent's keys allow", async () => {
  const a = await agent("Matrix", { policy: { spacePermissions: { default: [], spaces: { [s.spaces.general.id]: ["read"] } } } });
  const p = await post(s.keys.member, "矩阵测试的帖子");
  expect((await call(a.key, "GET", `/posts/${p.id}`)).status).toBe(200);
  expect((await comment(a.key, p.id, "我来回答")).status).toBe(403);
  // A space outside the matrix is not readable at all.
  const intro = await post(s.keys.admin, "介绍空间的帖子", s.spaces.intros.id);
  expect((await call(a.key, "GET", `/posts/${intro.id}`)).status).toBe(404);
  expect((await call(a.key, "GET", `/spaces/${s.spaces.intros.id}/posts`)).status).toBe(404);
  // Changes apply at once.
  await call(admin, "PUT", `/agents/${a.id}/policy`, { spacePermissions: { default: [], spaces: { [s.spaces.general.id]: ["read", "comment"] } } });
  expect((await comment(a.key, p.id, "我来回答")).status).toBe(200);
  await call(admin, "PUT", `/agents/${a.id}/policy`, { spacePermissions: null });
  expect((await call(a.key, "GET", `/posts/${intro.id}`)).status).toBe(200);
  expect((await call(admin, "PUT", `/agents/${a.id}/policy`, { spacePermissions: { default: [], spaces: { [crypto.randomUUID()]: ["read"] } } })).status).toBe(400);
});

test("daily quotas stop an agent's writes", async () => {
  const a = await agent("Quota", { policy: { dailyQuota: 2 } });
  const p = await post(s.keys.member, "配额测试");
  expect((await comment(a.key, p.id, "一")).status).toBe(200);
  expect((await comment(a.key, p.id, "二")).status).toBe(200);
  const third = await comment(a.key, p.id, "三");
  expect(third.status).toBe(429);
  expect(await db.select().from(schema.comments).where(and(eq(schema.comments.postId, p.id), eq(schema.comments.authorId, a.id)))).toHaveLength(2);
  const detail = await call(admin, "GET", `/agents/${a.id}`);
  expect(detail.json.usage.today).toBe(2);
  await call(admin, "PUT", `/agents/${a.id}/policy`, { dailyQuota: null });
  expect((await comment(a.key, p.id, "三")).status).toBe(200);
});

test("approval rules: agent comments wait for review, agent DMs become approval cards", async () => {
  const a = await agent("Careful", { policy: { approvalActions: ["comments.create", "chat.dm"] } });
  const p = await post(s.keys.member, "审批规则测试");
  const held = await comment(a.key, p.id, "需要审批的评论");
  expect(held.json.status).toBe("pending");
  const [review] = await db.select().from(schema.contentReviews).where(eq(schema.contentReviews.subjectId, held.json.id));
  expect(review!.reasons).toEqual(["agent_approval"]);
  // Members do not see it until a person approves it.
  const seen = await call(s.keys.member, "GET", `/posts/${p.id}/comments`);
  expect(seen.json.items.map((c: any) => c.id)).not.toContain(held.json.id);
  expect((await call(admin, "POST", `/moderation/reviews/${review!.id}/decide`, { decision: "approve" })).status).toBe(200);
  expect((await call(s.keys.member, "GET", `/posts/${p.id}/comments`)).json.items.map((c: any) => c.id)).toContain(held.json.id);

  // DMs to a member who has not written first need a person.
  const room = await call(a.key, "POST", "/conversations/dm", { actorId: s.actors.member.id });
  expect(room.status).toBe(200);
  const dm = await call(a.key, "POST", `/conversations/${room.json.id}/messages`, { body: doc("你好") });
  expect(dm.status).toBe(403);
  const shy = await member("Shy");
  await db.update(schema.actors).set({ allowAgentDms: false }).where(eq(schema.actors.id, shy.id));
  const card = await call(a.key, "POST", "/agents/me/dm-requests", { recipientIds: [s.actors.member.id, shy.id], text: "{名字}，本周活动报名开始了" });
  expect(card.json).toMatchObject({ status: "pending", recipientCount: 2 });
  // Members neither see nor decide approval cards.
  expect((await call(s.keys.member, "GET", "/agents/dm-requests")).status).toBe(403);
  expect((await call(a.key, "POST", `/agents/dm-requests/${card.json.id}/decide`, { decision: "send" })).status).toBe(403);
  const pending = await call(admin, "GET", "/agents/dm-requests");
  expect(pending.json.items.map((c: any) => c.id)).toContain(card.json.id);
  const sent = await call(admin, "POST", `/agents/dm-requests/${card.json.id}/decide`, { decision: "send" });
  // The member who refuses agents writing first is skipped.
  expect(sent.json).toMatchObject({ status: "sent", result: { sent: 1, skipped: 1 } });
  const messages = await call(s.keys.member, "GET", `/conversations/${room.json.id}/messages`);
  expect(messages.json.items.map((m: any) => m.bodyText)).toContain("Mia，本周活动报名开始了");
  // Once the member wrote, the agent replies without a card.
  await call(s.keys.member, "POST", `/conversations/${room.json.id}/messages`, { body: doc("好的，谢谢") });
  expect((await call(a.key, "POST", `/conversations/${room.json.id}/messages`, { body: doc("不客气") })).status).toBe(200);
});

test("skip if someone already answered: any person, staff, or an accepted answer", async () => {
  const mod = await member("Staffer", "moderator");
  const other = await member("Other");
  const a = await agent("Polite", { policy: { skipIfAnswered: "any_human" } });

  const fresh = await post(s.keys.member, "还没人回答的问题");
  expect((await comment(a.key, fresh.id, "我来回答")).status).toBe(200);
  const answered = await post(s.keys.member, "已经有人回答的问题");
  // The author's own follow-up is not an answer.
  await comment(s.keys.member, answered.id, "补充一下问题");
  expect((await comment(a.key, answered.id, "我来回答")).status).toBe(200);
  const c = await comment(other.key, answered.id, "我知道");
  const skipped = await comment(a.key, answered.id, "我来回答");
  expect(skipped.status).toBe(409);
  // Replies in a thread are a conversation, not an answer.
  expect((await comment(a.key, answered.id, "补充", c.json.id)).status).toBe(200);

  await call(admin, "PUT", `/agents/${a.id}/policy`, { skipIfAnswered: "staff" });
  const p2 = await post(s.keys.member, "等版主回答");
  await comment(other.key, p2.id, "我猜是这样");
  expect((await comment(a.key, p2.id, "我来回答")).status).toBe(200);
  await comment(mod.key, p2.id, "官方回答");
  expect((await comment(a.key, p2.id, "我来回答")).status).toBe(409);

  await call(admin, "PUT", `/agents/${a.id}/policy`, { skipIfAnswered: "accepted" });
  const p3 = await post(s.keys.member, "采纳测试");
  const best = await comment(other.key, p3.id, "这是答案");
  expect((await comment(a.key, p3.id, "我也来")).status).toBe(200);
  // Only the author (or a moderator), people only, accepts an answer.
  expect((await call(other.key, "PUT", `/posts/${p3.id}/accepted-answer`, { commentId: best.json.id })).status).toBe(403);
  expect((await call(a.key, "PUT", `/posts/${p3.id}/accepted-answer`, { commentId: best.json.id })).status).toBe(403);
  const accepted = await call(s.keys.member, "PUT", `/posts/${p3.id}/accepted-answer`, { commentId: best.json.id });
  expect(accepted.json.acceptedCommentId).toBe(best.json.id);
  expect((await call(s.keys.member, "GET", `/posts/${p3.id}`)).json.acceptedCommentId).toBe(best.json.id);
  expect((await comment(a.key, p3.id, "我也来")).status).toBe(409);
  await call(mod.key, "PUT", `/posts/${p3.id}/accepted-answer`, { commentId: null });
  expect((await comment(a.key, p3.id, "我也来")).status).toBe(200);
});

test("webhooks: wake-ups are signed, retried with backoff and logged; content never travels", async () => {
  // Whatever earlier tests left is delivered before this agent subscribes.
  await drain();
  const a = await agent("Hooked", { actions: ["posts.read", "spaces.read", "chat.read", "chat.write"] });
  await drain();
  await call(admin, "PUT", `/agents/${a.id}/policy`, { subscribedEvents: ["post.created"] });
  const hook = await call(admin, "POST", `/agents/${a.id}/webhooks`, { url: "https://agent.example/hook", events: ["mention", "dm", "post.created"] });
  expect(hook.status).toBe(200);
  expect(hook.json.secret).toStartWith("whsec_");
  expect((await call(admin, "POST", `/agents/${a.id}/webhooks`, { url: "http://agent.example/hook", events: [] })).status).toBe(400);
  expect((await call(s.keys.member, "POST", `/agents/${a.id}/webhooks`, { url: "https://x.example", events: [] })).status).toBe(403);
  await drain();

  requests.length = 0;
  respond = (i) => new Response(i === 1 ? "down" : "ok", { status: i === 1 ? 500 : 200 });
  const p = await post(s.keys.member, "需要帮忙：秘密内容不应出现在回调里", s.spaces.general.id, [a.id]);
  // A mention in a secret space the agent cannot read wakes nobody.
  await post(s.keys.admin, "staff only", s.spaces.staff.id, [a.id]);
  await drain();
  // One wake-up for the mention (it wins over post.created); the first attempt failed.
  const deliveries = await call(admin, "GET", `/agents/${a.id}/webhooks/${hook.json.id}/deliveries`);
  expect(deliveries.json.items).toHaveLength(1);
  expect(deliveries.json.items[0]).toMatchObject({ eventType: "mention", status: "pending", attempts: 1, responseStatus: 500, lastError: "HTTP 500" });
  const [queued] = await db
    .select()
    .from(schema.outboxEvents)
    .where(and(eq(schema.outboxEvents.type, "agent_webhook.deliver"), eq(schema.outboxEvents.payload, { subjectType: "agent_webhook_delivery", subjectId: deliveries.json.items[0].id, actorId: a.id, communityId: s.communityId })));
  expect(queued!.availableAt.getTime()).toBeGreaterThan(Date.now());
  await db.update(schema.outboxEvents).set({ availableAt: new Date(0) }).where(eq(schema.outboxEvents.id, queued!.id));
  await drain();
  const after = await call(admin, "GET", `/agents/${a.id}/webhooks/${hook.json.id}/deliveries`);
  expect(after.json.items[0]).toMatchObject({ status: "succeeded", attempts: 2, responseStatus: 200 });

  const last = requests.at(-1)!;
  expect(last.url).toBe("https://agent.example/hook");
  expect(last.headers.get("x-terminus-event")).toBe("mention");
  const signature = last.headers.get("x-terminus-signature")!;
  expect(verifyWebhookSignature(hook.json.secret, last.body, signature)).toBe(true);
  expect(verifyWebhookSignature(hook.json.secret, last.body.replace("mention", "dm"), signature)).toBe(false);
  expect(verifyWebhookSignature("whsec_wrong", last.body, signature)).toBe(false);
  const payload = JSON.parse(last.body);
  expect(payload).toMatchObject({ type: "mention", agentId: a.id, postId: p.id, subject: { type: "post", id: p.id }, actorId: s.actors.member.id });
  expect(last.body).not.toContain("秘密内容");
  expect(requests.some((r) => JSON.parse(r.body).spaceId === s.spaces.staff.id)).toBe(false);

  // A DM to the agent wakes it; a receiver that keeps failing is given up after the last attempt.
  respond = () => new Response("nope", { status: 503 });
  const room = await call(s.keys.member, "POST", "/conversations/dm", { actorId: a.id });
  await call(s.keys.member, "POST", `/conversations/${room.json.id}/messages`, { body: doc("在吗") });
  await drain();
  const [dmDelivery] = (await call(admin, "GET", `/agents/${a.id}/webhooks/${hook.json.id}/deliveries`)).json.items;
  expect(dmDelivery).toMatchObject({ eventType: "dm", status: "pending", attempts: 1 });
  await db.update(schema.agentWebhookDeliveries).set({ attempts: MAX_DELIVERY_ATTEMPTS - 1 }).where(eq(schema.agentWebhookDeliveries.id, dmDelivery.id));
  await db.update(schema.outboxEvents).set({ availableAt: new Date(0) }).where(eq(schema.outboxEvents.type, "agent_webhook.deliver"));
  await drain();
  const [given] = (await call(admin, "GET", `/agents/${a.id}/webhooks/${hook.json.id}/deliveries`)).json.items;
  expect(given).toMatchObject({ id: dmDelivery.id, status: "failed", attempts: MAX_DELIVERY_ATTEMPTS, responseStatus: 503 });

  // Subscribed: a new post wakes it (no mention), and a ping tests the hook.
  respond = () => new Response("ok");
  await post(s.keys.member, "普通新帖");
  await call(admin, "POST", `/agents/${a.id}/webhooks/${hook.json.id}/ping`);
  await drain();
  const types = (await call(admin, "GET", `/agents/${a.id}/webhooks/${hook.json.id}/deliveries`)).json.items.map((d: any) => d.eventType);
  expect(types).toContain("post.created");
  expect(types).toContain("ping");
  // Rotating the secret returns the new one once.
  const rotated = await call(admin, "PATCH", `/agents/${a.id}/webhooks/${hook.json.id}`, { rotateSecret: true });
  expect(rotated.json.secret).toStartWith("whsec_");
  expect(rotated.json.secret).not.toBe(hook.json.secret);
}, 60_000);

test("agents read their wake-ups by polling or as a server-sent event stream", async () => {
  const a = await agent("Streamer");
  expect((await call(s.keys.member, "GET", "/agents/me/wakeups")).status).toBe(403);
  await call(s.keys.member, "POST", "/conversations/dm", { actorId: a.id }).then((room) => call(s.keys.member, "POST", `/conversations/${room.json.id}/messages`, { body: doc("你好") }));
  await drain();
  const start = await call(a.key, "GET", "/agents/me/wakeups");
  expect(start.json.items.map((w: any) => w.type)).toEqual(["dm"]);
  const cursor = start.json.cursor;
  await post(s.keys.member, "叫一下 Streamer", s.spaces.general.id, [a.id]);
  await drain();
  const polled = await call(a.key, "GET", `/agents/me/wakeups?after=${cursor}`);
  expect(polled.json.items.map((w: any) => w.type)).toEqual(["mention"]);

  const controller = new AbortController();
  const res = await app.fetch(
    new Request(`http://test/api/v1/agents/me/events?after=${cursor}`, { headers: { authorization: `Bearer ${a.key}` }, signal: controller.signal }),
  );
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  const reader = res.body!.getReader();
  let text = "";
  for (let i = 0; i < 20 && !text.includes("mention"); i++) text += new TextDecoder().decode((await reader.read()).value);
  controller.abort();
  await reader.cancel().catch(() => {});
  expect(text).toContain(`"agentId":"${a.id}"`);
  expect(text).toContain('"type":"mention"');
}, 60_000);

test("问知了: answers cite what the member can see; hand-off, takeover and hand-back", async () => {
  const owner = await member("Owner");
  const helper = await call(admin, "POST", "/agents", { handle: `zhiliao${n++}`, displayName: "知了", bio: "社区问答", suggestedQuestions: ["怎么报名？"], isAssistant: true, ownerActorId: owner.id });
  await post(s.keys.admin, "报名流程：在活动页点报名按钮即可");
  await post(s.keys.admin, "秘密报名渠道", s.spaces.staff.id);

  const info = await call(s.keys.member, "GET", "/assistant");
  expect(info.json).toMatchObject({ agent: { id: helper.json.id, kind: "agent" }, bio: "社区问答", suggestedQuestions: ["怎么报名？"], owner: { id: owner.id } });

  const conv = await call(s.keys.member, "POST", "/assistant/conversations", { question: "报名流程" });
  expect(conv.status).toBe(200);
  expect(conv.json.status).toBe("ai");
  const [question, answer] = conv.json.messages;
  expect(question).toMatchObject({ role: "member", text: "报名流程" });
  expect(answer.role).toBe("agent");
  expect(answer.citations.length).toBeGreaterThan(0);
  expect(answer.citations.every((c: any) => c.spaceId !== s.spaces.staff.id)).toBe(true);

  // Only the member (and those who handle it) can read it; only the member rates it.
  const stranger = await member("Stranger");
  expect((await call(stranger.key, "GET", `/assistant/conversations/${conv.json.id}`)).status).toBe(404);
  expect((await call(stranger.key, "PUT", `/assistant/messages/${answer.id}/rating`, { helpful: true })).status).toBe(404);
  expect((await call(s.keys.member, "PUT", `/assistant/messages/${question.id}/rating`, { helpful: true })).status).toBe(400);
  expect((await call(s.keys.member, "PUT", `/assistant/messages/${answer.id}/rating`, { helpful: false })).json.helpful).toBe(false);
  expect((await call(stranger.key, "GET", "/assistant/inbox")).status).toBe(403);

  const handed = await call(s.keys.member, "POST", `/assistant/conversations/${conv.json.id}/handoff`, { note: "没找到我要的" });
  expect(handed.json.status).toBe("handed_off");
  const [notice] = await db.select().from(schema.notifications).where(and(eq(schema.notifications.recipientId, owner.id), eq(schema.notifications.type, "assistant.handoff")));
  expect(notice!.subjectId).toBe(conv.json.id);
  // While handed off the agent stays quiet.
  const waiting = await call(s.keys.member, "POST", `/assistant/conversations/${conv.json.id}/messages`, { text: "还在吗？" });
  expect(waiting.json.messages.map((m: any) => m.role)).toEqual(["member", "agent", "member"]);

  // The owner (not staff) sees it in the AI inbox and takes over; a handler must take over before replying.
  const inbox = await call(owner.key, "GET", "/assistant/inbox");
  expect(inbox.json.items.map((c: any) => c.id)).toContain(conv.json.id);
  expect((await call(owner.key, "POST", `/assistant/conversations/${conv.json.id}/messages`, { text: "我来" })).status).toBe(409);
  expect((await call(stranger.key, "POST", `/assistant/conversations/${conv.json.id}/takeover`)).status).toBe(404);
  const taken = await call(owner.key, "POST", `/assistant/conversations/${conv.json.id}/takeover`);
  expect(taken.json).toMatchObject({ status: "human", takenOverBy: { id: owner.id } });
  const reply = await call(owner.key, "POST", `/assistant/conversations/${conv.json.id}/messages`, { text: "报名入口在活动页右上角" });
  expect(reply.json.messages.at(-1)).toMatchObject({ role: "human", author: { id: owner.id } });
  const mine = await call(s.keys.member, "GET", `/assistant/conversations/${conv.json.id}`);
  expect(mine.json).toMatchObject({ status: "human", takenOverBy: { id: owner.id } });
  const [replied] = await db.select().from(schema.notifications).where(and(eq(schema.notifications.recipientId, s.actors.member.id), eq(schema.notifications.type, "assistant.replied")));
  expect(replied).toBeDefined();

  const back = await call(owner.key, "POST", `/assistant/conversations/${conv.json.id}/handback`);
  expect(back.json.status).toBe("ai");
  const again = await call(s.keys.member, "POST", `/assistant/conversations/${conv.json.id}/messages`, { text: "报名截止时间" });
  expect(again.json.messages.at(-1).role).toBe("agent");
  const list = await call(s.keys.member, "GET", "/assistant/conversations");
  expect(list.json.items[0]).toMatchObject({ id: conv.json.id, lastMessage: { role: "agent" } });
  // Agents do not hold "问知了" conversations of their own.
  expect((await call(s.keys.agent, "POST", "/assistant/conversations", { question: "hi" })).status).toBe(403);
});

test("analytics: answers, helpful and hand-off rates, time saved", async () => {
  const a = await agent("Counter", { profile: { isAssistant: true } });
  const asker = await member("Asker");
  const c1 = await call(asker.key, "POST", "/assistant/conversations", { question: "第一个问题" });
  await call(asker.key, "PUT", `/assistant/messages/${c1.json.messages[1].id}/rating`, { helpful: true });
  const c2 = await call(asker.key, "POST", "/assistant/conversations", { question: "第二个问题" });
  await call(asker.key, "PUT", `/assistant/messages/${c2.json.messages[1].id}/rating`, { helpful: false });
  await call(asker.key, "POST", `/assistant/conversations/${c2.json.id}/handoff`, {});
  const p = await post(asker.key, "分析用的帖子");
  expect((await comment(a.key, p.id, "顶层回答")).status).toBe(200);
  expect((await call(s.keys.member, "GET", "/agents/analytics")).status).toBe(403);
  const stats = await call(admin, "GET", `/agents/analytics?agentId=${a.id}&days=7`);
  expect(stats.status).toBe(200);
  expect(stats.json.items[0]).toMatchObject({
    agent: { id: a.id },
    answers: 3,
    conversationAnswers: 2,
    commentAnswers: 1,
    helpful: 1,
    unhelpful: 1,
    helpfulRate: 0.5,
    conversations: 2,
    handoffs: 1,
    handoffRate: 0.5,
    // One rated-up answer in a conversation that stayed with the agent, plus the comment.
    minutesSaved: 2 * MINUTES_SAVED_PER_ANSWER,
  });
  expect(stats.json.items[0].actions).toBeGreaterThanOrEqual(3);
  expect(stats.json.daily.reduce((sum: number, d: any) => sum + d.answers, 0)).toBe(3);
});

test("workflows: triggers and single-purpose agent actions, logged once per subject", async () => {
  await drain();
  const a = await agent("Flow", { actions: ["posts.read"] });
  expect((await call(s.keys.member, "POST", "/workflows", { name: "x", agentId: a.id, trigger: { kind: "member_joined" }, action: { kind: "agent_dm", text: "hi" } })).status).toBe(403);
  // Actions must fit the trigger.
  expect((await call(admin, "POST", "/workflows", { name: "x", agentId: a.id, trigger: { kind: "member_joined" }, action: { kind: "ai_retitle" } })).status).toBe(400);
  const create = (name: string, trigger: unknown, action: unknown) => call(admin, "POST", "/workflows", { name, agentId: a.id, trigger, action });
  const greet = await create("欢迎评论", { kind: "post_created", spaceId: s.spaces.general.id }, { kind: "agent_comment", text: "欢迎 {名字}！" });
  expect(greet.status).toBe(200);
  const flag = await create("广告举报", { kind: "keyword", keywords: ["加微信"] }, { kind: "ai_flag", risk: "medium" });
  const retitle = await create("改标题", { kind: "keyword", keywords: ["求助"] }, { kind: "ai_retitle" });
  await db.insert(schema.topics).values({ spaceId: s.spaces.general.id, name: "部署" });
  const tag = await create("打话题", { kind: "keyword", keywords: ["部署"] }, { kind: "ai_topic" });
  const welcome = await create("新人私信", { kind: "member_joined" }, { kind: "agent_dm", text: "{名字}，欢迎来到{社区名}" });

  const p = await post(s.keys.member, "求助 部署 一直失败。加微信聊");
  await drain();
  await drain();
  const agentComments = await db.select().from(schema.comments).where(and(eq(schema.comments.postId, p.id), eq(schema.comments.authorId, a.id)));
  expect(agentComments.map((c) => c.bodyText)).toEqual(["欢迎 Mia！"]);
  const [report] = await db.select().from(schema.reports).where(and(eq(schema.reports.subjectId, p.id), eq(schema.reports.reporterId, a.id)));
  expect(report).toMatchObject({ suggestedAction: "remove", risk: "medium", note: zh("Matched keywords: {keywords}", { keywords: "加微信" }) });
  const suggestions = await db.select().from(schema.postSuggestions).where(eq(schema.postSuggestions.postId, p.id));
  expect(suggestions.find((x) => x.kind === "title")!.value.title).toBe("求助 部署 一直失败");
  expect(suggestions.find((x) => x.kind === "topics")!.value.topicIds).toHaveLength(1);
  // The post itself is untouched: people decide.
  const [fresh] = await db.select().from(schema.posts).where(eq(schema.posts.id, p.id));
  expect(fresh!.title).toBe(p.title);

  const runs = async (id: string) => (await call(admin, "GET", `/workflows/${id}/runs`)).json.items;
  expect((await runs(greet.json.id))[0]).toMatchObject({ subjectId: p.id, status: "done" });
  expect((await runs(flag.json.id))[0].status).toBe("suggested");
  expect((await runs(retitle.json.id))[0].status).toBe("suggested");
  expect((await runs(tag.json.id))[0].status).toBe("suggested");
  // Delivered twice, run once.
  const [source] = await db.select().from(schema.outboxEvents).where(and(eq(schema.outboxEvents.type, "posts.create"), eq(schema.outboxEvents.payload, { spaceId: s.spaces.general.id, status: "published", subjectType: "post", subjectId: p.id, actorId: s.actors.member.id, communityId: s.communityId })));
  await db.update(schema.outboxEvents).set({ processedAt: null }).where(eq(schema.outboxEvents.id, source!.id));
  await drain();
  expect(await runs(greet.json.id)).toHaveLength(1);

  // Member joined: a DM from the agent; someone who refuses agents writing first is skipped and logged.
  const [newcomer] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `new${n++}`, displayName: "Nina" }).returning();
  const [shy] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `shy${n++}`, displayName: "Shy", allowAgentDms: false }).returning();
  await admitMember(db, newcomer!);
  await admitMember(db, shy!);
  await drain();
  const welcomes = await runs(welcome.json.id);
  expect(welcomes.find((r: any) => r.subjectId === newcomer!.id).status).toBe("done");
  expect(welcomes.find((r: any) => r.subjectId === shy!.id).status).toBe("skipped");
  const dms = await db
    .select({ text: schema.chatMessages.bodyText })
    .from(schema.chatMessages)
    .innerJoin(schema.chatParticipants, eq(schema.chatParticipants.roomId, schema.chatMessages.roomId))
    .where(and(eq(schema.chatParticipants.actorId, newcomer!.id), eq(schema.chatMessages.authorId, a.id)));
  expect(dms.map((d) => d.text)).toEqual([expect.stringContaining("Nina，欢迎来到")]);

  // The agent's own rules apply: with "skip if answered", a post someone answered is skipped.
  await call(admin, "PATCH", `/workflows/${welcome.json.id}`, { enabled: false });
  await call(admin, "PUT", `/agents/${a.id}/policy`, { skipIfAnswered: "any_human", approvalActions: ["comments.create"] });
  const p2 = await post(s.keys.member, "第二篇");
  await drain();
  const held = await db.select().from(schema.comments).where(and(eq(schema.comments.postId, p2.id), eq(schema.comments.authorId, a.id)));
  expect(held[0]!.status).toBe("pending");
  expect((await runs(greet.json.id)).find((r: any) => r.subjectId === p2.id).status).toBe("suggested");

  // Event ended: one approval card to DM everyone who went (several members at once).
  const space = await call(admin, "POST", "/spaces", { type: "events", name: `活动 ${n++}` });
  const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const ev = await call(admin, "POST", "/events", { spaceId: space.json.id, title: "分享会", body: doc("分享会"), startsAt: inHours(1), endsAt: inHours(2), timezone: "Asia/Shanghai", location: { type: "tbd" } });
  expect(ev.status).toBe(200);
  const goers = [s.actors.member.id, s.actors.admin.id];
  await db.insert(schema.spaceMembers).values(goers.map((actorId) => ({ spaceId: space.json.id, actorId }))).onConflictDoNothing();
  for (const key of [s.keys.member, s.keys.admin]) expect((await call(key, "POST", `/events/${ev.json.id}/rsvp`, { status: "going" })).status).toBe(200);
  await db.update(schema.events).set({ startsAt: new Date(Date.now() - 2 * 3_600_000), endsAt: new Date(Date.now() - 3_600_000) }).where(eq(schema.events.postId, ev.json.id));
  const after = await create("会后私信", { kind: "event_ended", spaceId: space.json.id }, { kind: "agent_dm", text: "{名字}，感谢参加！" });
  await runEventEndedWorkflows(db);
  await runEventEndedWorkflows(db);
  const eventRuns = await runs(after.json.id);
  expect(eventRuns).toHaveLength(1);
  expect(eventRuns[0]).toMatchObject({ subjectId: ev.json.id, status: "suggested" });
  const cards = await db.select().from(schema.agentDmRequests).where(eq(schema.agentDmRequests.workflowId, after.json.id));
  expect(cards[0]!.recipientIds.sort()).toEqual(goers.sort());

  const listed = await call(admin, "GET", "/workflows");
  expect(listed.json.items.find((w: any) => w.id === greet.json.id).runs.done).toBeGreaterThanOrEqual(1);
  expect((await call(admin, "DELETE", `/workflows/${tag.json.id}`)).status).toBe(200);
  expect(await db.select().from(schema.workflowRuns).where(inArray(schema.workflowRuns.workflowId, [tag.json.id]))).toHaveLength(0);
}, 60_000);

test("members can say agents may not message them first (#6), and MCP stays admin-only", async () => {
  const settings = await call(s.keys.member, "PUT", "/chat/settings", { allowAgentDms: false });
  expect(settings.status).toBe(200);
  const a = await agent("Pushy");
  expect((await call(a.key, "POST", "/conversations/dm", { actorId: s.actors.member.id })).status).toBe(403);
  await call(s.keys.member, "PUT", "/chat/settings", { allowAgentDms: true });
  const mcp = (key: string) =>
    app.fetch(
      new Request("http://test/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "agents_list", arguments: {} } }),
      }),
    );
  expect((await mcp(s.keys.member)).status).toBe(403);
  const viaMcp = (await (await mcp(admin)).json()) as any;
  expect(viaMcp.result.isError).toBeFalsy();
  const asAgent = (await (await mcp(a.key)).json()) as any;
  expect(asAgent.result.isError).toBe(true);
});

afterAll(() => db.$client.end());
