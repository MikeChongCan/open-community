import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { issueApiKey } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";
import { translate } from "@terminus/i18n/server";

/** Server text as members of the test community read it (its default language, zh-CN), whatever the catalogs hold. */
const zh = (id: string, values?: Record<string, unknown>) => translate("zh-CN", { id }, values);

/** Gamification (#10): points from likes, agent exclusion, levels and their settings, leaderboard windows and exclusions, level gates. */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db);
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

const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

/** A signed-up member (listed in the directory, so rankable). */
async function member(name: string, opts: { role?: "admin" | "moderator" | "member"; showInDirectory?: boolean } = {}) {
  const handle = `${name}${n++}`;
  const userId = Bun.randomUUIDv7();
  await db.insert(schema.users).values({ id: userId, name, email: `${handle}@${s.communityId}.test` });
  const [actor] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", userId, handle, displayName: name, role: opts.role ?? "member", showInDirectory: opts.showInDirectory ?? true })
    .returning();
  await db.insert(schema.spaceMembers).values({ spaceId: s.spaces.general.id, actorId: actor!.id });
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

async function post(key: string, spaceId = s.spaces.general.id) {
  const res = await call(key, "POST", `/spaces/${spaceId}/posts`, { title: `Post ${n++}`, body: doc("hello") });
  expect(res.status).toBe(200);
  return res.json.id as string;
}

const like = (key: string, subjectId: string, emoji = "👍", subjectType = "post") => call(key, "POST", "/reactions", { subjectType, subjectId, emoji });
const standing = async (actorId: string) => (await db.select().from(schema.memberPoints).where(eq(schema.memberPoints.actorId, actorId)))[0];
const ledger = (actorId: string) => db.select().from(schema.pointEvents).where(eq(schema.pointEvents.actorId, actorId)).orderBy(schema.pointEvents.createdAt);
const board = async (key: string, window: string) => (await call(key, "GET", `/leaderboard?window=${window}&limit=100`)).json;

beforeAll(async () => {
  s = await seed(db, `gamification-${Date.now()}`);
  admin = s.keys.admin;
});

test("a like is one point, written to the ledger; several emoji from one person count once; taking it back removes it", async () => {
  const ann = await member("Ann");
  const bob = await member("Bob");
  const postId = await post(ann.key);
  expect((await like(bob.key, postId)).json.reacted).toBe(true);
  expect((await standing(ann.id))!.points).toBe(1);
  await like(bob.key, postId, "🎉");
  expect((await standing(ann.id))!.points).toBe(1);
  await like(bob.key, postId); // takes 👍 back; 🎉 still stands
  expect((await standing(ann.id))!.points).toBe(1);
  await like(bob.key, postId, "🎉");
  expect((await standing(ann.id))!.points).toBe(0);
  expect((await ledger(ann.id)).map((e) => [e.kind, e.points, e.giverId])).toEqual([
    ["like_received", 1, bob.id],
    ["like_removed", -1, bob.id],
  ]);

  // Comments earn points too; liking your own post or comment does not.
  const comment = (await call(ann.key, "POST", `/posts/${postId}/comments`, { body: doc("me too") })).json;
  await like(bob.key, comment.id, "👍", "comment");
  await like(ann.key, postId);
  await like(ann.key, comment.id, "👍", "comment");
  expect((await standing(ann.id))!.points).toBe(1);
});

test("agents earn nothing, their likes give nothing, and they have no level", async () => {
  const ann = await member("Ann");
  const postId = await post(ann.key);
  const agentKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "poster", scopes: { actions: ["*"] } });
  expect((await like(agentKey, postId)).status).toBe(200);
  expect(await standing(ann.id)).toBeUndefined();

  await db.insert(schema.spaceMembers).values({ spaceId: s.spaces.general.id, actorId: s.actors.agent.id }).onConflictDoNothing();
  const byAgent = await post(agentKey);
  await like(ann.key, byAgent);
  expect(await standing(s.actors.agent.id)).toBeUndefined();
  const profile = await call(admin, "GET", `/members/${s.actors.agent.id}/profile`);
  expect(profile.json.level).toBeNull();
  expect(profile.json.actor.level).toBeNull();
  const human = await call(admin, "GET", `/members/${ann.id}/profile`);
  expect(human.json.level).toMatchObject({ level: 1, points: 0 });
  expect(human.json.actor.level).toBe(1);
});

test("levels: defaults, renaming and thresholds (admins), level-up notifications, member counts", async () => {
  const defaults = (await call(admin, "GET", "/gamification")).json;
  expect(defaults.levels.map((l: any) => l.minPoints)).toEqual([0, 5, 20, 65, 155, 515, 2015, 8015, 33015]);
  expect(defaults.levels[2].name).toBe(zh("Level {level}", { level: 3 }));

  const ann = await member("Ann");
  const fans = await Promise.all([member("F1"), member("F2"), member("F3")]);
  const postId = await post(ann.key);
  for (const f of fans) await like(f.key, postId);
  expect((await standing(ann.id))!).toMatchObject({ points: 3, level: 1 });

  const levels = [0, 2, 4, 6, 8, 10, 12, 14, 16].map((minPoints, i) => ({ name: i === 1 ? "新星" : i === 2 ? "Niveau 3" : null, minPoints }));
  expect((await call(ann.key, "PUT", "/gamification/settings", { levels })).status).toBe(403);
  const bad = levels.map((l, i) => (i === 3 ? { ...l, minPoints: 1 } : l));
  expect((await call(admin, "PUT", "/gamification/settings", { levels: bad })).status).toBe(400);
  const updated = await call(admin, "PUT", "/gamification/settings", { levels });
  expect(updated.status).toBe(200);
  expect(updated.json.levels[1]).toMatchObject({ name: "新星", renamed: true });
  // A default saved back from another language is no name of its own: it reads in the viewer's language again.
  expect(updated.json.levels[2]).toMatchObject({ name: zh("Level {level}", { level: 3 }), renamed: false });
  // Existing members move to their level under the new thresholds.
  expect((await standing(ann.id))!.level).toBe(2);

  const more = await member("F4");
  await like(more.key, postId);
  expect((await standing(ann.id))!).toMatchObject({ points: 4, level: 3 });
  const inbox = (await call(ann.key, "GET", "/notifications?limit=50")).json.items;
  const up = inbox.find((x: any) => x.type === "level.up");
  expect(up).toMatchObject({ category: "activity", data: { level: 3 } });
  const g = (await call(ann.key, "GET", "/gamification")).json;
  expect(g.me).toMatchObject({ points: 4, level: 3, nextLevelAt: 6 });
  expect(g.levels[2].memberCount).toBeGreaterThanOrEqual(1);

  // Back to the defaults for the other tests.
  await call(admin, "PUT", "/gamification/settings", { levels: defaults.levels.map((l: any) => ({ name: null, minPoints: l.minPoints })) });
  expect((await standing(ann.id))!.level).toBe(1);
});

test("leaderboard: 7 / 30 days / all time; admins, agents and hidden members are not ranked", async () => {
  const top = await member("Top");
  const old = await member("Old");
  const hidden = await member("Hidden", { showInDirectory: false });
  const boss = await member("Boss", { role: "admin" });
  const mod = await member("Mod", { role: "moderator" });
  const fans = await Promise.all([member("G1"), member("G2"), member("G3")]);
  for (const author of [top, hidden, boss, mod]) {
    const postId = await post(author.key);
    for (const f of fans) await like(f.key, postId);
  }
  // Points earned long ago: in all-time only (and 20 days ago: in 30 days, not in 7).
  const day = 86_400_000;
  const ago = (d: number) => new Date(Date.now() - d * day);
  await db.insert(schema.pointEvents).values([
    ...Array.from({ length: 10 }, () => ({ communityId: s.communityId, actorId: old.id, kind: "like_received" as const, points: 1, createdAt: ago(40) })),
    { communityId: s.communityId, actorId: old.id, kind: "like_received" as const, points: 1, createdAt: ago(20) },
  ]);
  await db.insert(schema.memberPoints).values({ actorId: old.id, communityId: s.communityId, points: 11 });

  const names = (b: any) => b.items.map((i: any) => i.actor.displayName);
  const week = await board(top.key, "7d");
  expect(names(week)).toContain("Top");
  expect(names(week)).toContain("Mod");
  for (const absent of ["Old", "Hidden", "Boss", "Guide"]) expect(names(week)).not.toContain(absent);
  const month = await board(top.key, "30d");
  expect(month.items.find((i: any) => i.actor.id === old.id)?.points).toBe(1);
  const all = await board(top.key, "all");
  expect(all.items.find((i: any) => i.actor.id === old.id)?.points).toBe(11);
  expect(names(all)).not.toContain("Hidden");
  expect(names(all)).not.toContain("Boss");
  // Ranks: more points first; ties share a rank.
  const ranks = all.items.map((i: any) => [i.rank, i.points]);
  for (let i = 1; i < ranks.length; i++) {
    expect(ranks[i][1]).toBeLessThanOrEqual(ranks[i - 1][1]);
    if (ranks[i][1] === ranks[i - 1][1]) expect(ranks[i][0]).toBe(ranks[i - 1][0]);
  }
  expect(week.me).toMatchObject({ points: 3, actor: { id: top.id } });
  expect((await board(boss.key, "7d")).me).toBeNull();
  expect((await board(hidden.key, "all")).me).toBeNull();
});

test("resetting points: human admins only, the ledger keeps a reset event, windows start over, old likes are not taken back twice", async () => {
  const ann = await member("Ann");
  const fan = await member("Fan");
  const other = await member("Other");
  const postId = await post(ann.key);
  await like(fan.key, postId);
  await like(other.key, postId);
  expect((await standing(ann.id))!.points).toBe(2);

  expect((await call(ann.key, "POST", "/gamification/reset", { actorId: ann.id })).status).toBe(403);
  const agentKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "manager", scopes: { actions: ["gamification.manage"] } });
  expect((await call(agentKey, "POST", "/gamification/reset", { actorId: ann.id })).status).toBe(403);
  const reset = await call(admin, "POST", "/gamification/reset", { actorId: ann.id });
  expect(reset.json).toEqual({ ok: true, members: 1 });
  expect((await standing(ann.id))!).toMatchObject({ points: 0, level: 1 });
  expect((await ledger(ann.id)).at(-1)).toMatchObject({ kind: "reset", points: -2 });
  expect((await board(ann.key, "7d")).me).toBeNull();

  // Taking back a like from before the reset does not go below zero; a new like counts.
  await like(fan.key, postId);
  expect((await standing(ann.id))!.points).toBe(0);
  await like(fan.key, postId);
  expect((await standing(ann.id))!.points).toBe(1);
  expect((await board(ann.key, "7d")).me).toMatchObject({ points: 1 });
});

test("level gates: posting in a space, writing in a chat space and starting DMs", async () => {
  const ann = await member("Ann");
  const fan = await member("Fan");
  const gated = (await call(admin, "POST", "/spaces", { name: `Gated ${n++}`, type: "posts", visibility: "open", writeMinLevel: 2 })).json;
  expect(gated.writeMinLevel).toBe(2);
  await call(ann.key, "POST", `/spaces/${gated.id}/join`);
  const view = (await call(ann.key, "GET", `/spaces/${gated.id}`)).json;
  expect(view).toMatchObject({ canWrite: true, canPost: false, levelLock: { requiredLevel: 2, level: 1 } });
  expect((await call(ann.key, "POST", `/spaces/${gated.id}/posts`, { title: "x", body: doc("x") })).status).toBe(403);
  // Admins and agents are not gated.
  expect((await call(admin, "POST", `/spaces/${gated.id}/posts`, { title: "x", body: doc("x") })).status).toBe(200);
  expect((await call(admin, "GET", `/spaces/${gated.id}`)).json.levelLock).toBeNull();

  const chat = (await call(admin, "POST", "/spaces", { name: `Lounge ${n++}`, type: "chat", visibility: "open", writeMinLevel: 2 })).json;
  await call(ann.key, "POST", `/spaces/${chat.id}/join`);
  const room = (await call(ann.key, "GET", `/spaces/${chat.id}/chat`)).json;
  expect(room).toMatchObject({ canWrite: false, restriction: "level_too_low", requiredLevel: 2 });
  expect((await call(ann.key, "POST", `/conversations/${room.id}/messages`, { body: doc("hi") })).status).toBe(403);

  // DMs between members unlock at a level; conversations with admins stay open.
  expect((await call(admin, "PUT", "/chat/community-settings", { dmMinLevel: 2 })).json.dmMinLevel).toBe(2);
  expect((await call(ann.key, "POST", "/conversations/dm", { actorId: fan.id })).status).toBe(403);
  expect((await call(ann.key, "POST", "/conversations/dm", { actorId: s.actors.admin.id })).status).toBe(200);
  expect((await call(ann.key, "GET", `/members/${fan.id}/profile`)).json.messageRestriction).toBe("level_too_low");

  // The leaderboard page lists what each level unlocks (only spaces the viewer can see).
  const secret = (await call(admin, "POST", "/spaces", { name: `Vault ${n++}`, type: "posts", visibility: "secret", writeMinLevel: 2 })).json;
  const g = (await call(ann.key, "GET", "/gamification")).json;
  const unlocks = g.levels[1].unlocks;
  expect(unlocks.some((u: any) => u.kind === "space" && u.space.id === gated.id)).toBe(true);
  expect(unlocks.some((u: any) => u.kind === "space" && u.space.id === chat.id)).toBe(true);
  expect(unlocks.some((u: any) => u.kind === "space" && u.space.id === secret.id)).toBe(false);
  expect(unlocks.some((u: any) => u.kind === "dms")).toBe(true);

  // Reaching level 2 (5 likes) unlocks all three.
  for (let i = 0; i < 5; i++) {
    const p = await post(ann.key);
    await like(fan.key, p);
  }
  expect((await standing(ann.id))!.level).toBe(2);
  expect((await call(ann.key, "POST", `/spaces/${gated.id}/posts`, { title: "y", body: doc("y") })).status).toBe(200);
  expect((await call(ann.key, "POST", `/conversations/${room.id}/messages`, { body: doc("hi") })).status).toBe(200);
  expect((await call(ann.key, "POST", "/conversations/dm", { actorId: fan.id })).status).toBe(200);
  await call(admin, "PUT", "/chat/community-settings", { dmMinLevel: 1 });
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());
