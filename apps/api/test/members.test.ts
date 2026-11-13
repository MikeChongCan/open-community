import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createAuth } from "@terminus/auth";
import { issueApiKey } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** Members (#9): profile fields, admin-only fields and the agent scope, directory filters, privacy, tags, online status, follows. */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const origin = "http://localhost:5173";
let app: ReturnType<typeof createApp>;
let s: Awaited<ReturnType<typeof seed>>;
let slug: string;
let n = 0;

async function call(key: string | null, method: string, path: string, body?: unknown, cookie?: string) {
  const res = await app.fetch(
    new Request(`http://test${path.startsWith("/api/") ? path : `/api/v1${path}`}`, {
      method,
      headers: {
        ...(key ? { authorization: `Bearer ${key}` } : {}),
        ...(cookie ? { cookie } : {}),
        origin,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any, res };
}

/** A signed-up member (has a user account, so the directory lists them). */
async function member(name: string, opts: { spaces?: string[]; role?: "member" | "admin" } = {}) {
  const handle = `${name}${n++}`;
  const email = `${handle}@${slug}.test`;
  const userId = Bun.randomUUIDv7();
  await db.insert(schema.users).values({ id: userId, name, email });
  const [actor] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", userId, handle, displayName: name, email, role: opts.role ?? "member" })
    .returning();
  const spaces = opts.spaces ?? [s.spaces.general.id];
  if (spaces.length) await db.insert(schema.spaceMembers).values(spaces.map((spaceId) => ({ spaceId, actorId: actor!.id })));
  return { id: actor!.id, handle, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const directory = async (key: string, query: { q?: string; filters?: { key: string; op: string; value?: string }[] }) => {
  const params = new URLSearchParams({ limit: "100" });
  if (query.q) params.set("q", query.q);
  (query.filters ?? []).forEach((f, i) => {
    params.set(`filters[${i}][key]`, f.key);
    params.set(`filters[${i}][op]`, f.op);
    if (f.value !== undefined) params.set(`filters[${i}][value]`, f.value);
  });
  return call(key, "GET", `/directory?${params}`);
};
const names = (r: { json: any }) => (r.json.items as any[]).map((i) => i.actor.displayName).sort();

let fields: Record<"city" | "interests" | "place" | "headline" | "salary" | "note", string>;

beforeAll(async () => {
  slug = `members-${Date.now()}`;
  s = await seed(db, slug);
  const auth = createAuth({ db, baseURL: "http://test", secret: "test-secret-test-secret-test-secret", trustedOrigins: [origin], communitySlug: slug, sendEmail: () => {} });
  app = createApp(db, [], { auth, corsOrigins: [origin] });
  const make = async (body: Record<string, unknown>) => {
    const r = await call(s.keys.admin, "POST", "/profile-fields", body);
    expect(r.status).toBe(200);
    return r.json.id as string;
  };
  fields = {
    city: await make({ type: "short_text", label: "城市" }),
    interests: await make({ type: "multi_select", label: "兴趣", options: ["AI", "Design", "Music"] }),
    place: await make({ type: "location", label: "所在地" }),
    headline: await make({ type: "headline", label: "一句话介绍" }),
    salary: await make({ type: "number", label: "收入", adminOnly: true }),
    note: await make({ type: "short_text", label: "内部备注", memberEditable: false, showOnProfile: false }),
  };
});

test("profile fields: types are checked, admin-only fields reach admins and the member only, agents need members.fields.read", async () => {
  const alice = await member("Alice");
  const bob = await member("Bob");
  // Only one headline field; members cannot define fields.
  expect((await call(s.keys.admin, "POST", "/profile-fields", { type: "headline", label: "又一个" })).status).toBe(409);
  expect((await call(bob.key, "POST", "/profile-fields", { type: "short_text", label: "x" })).status).toBe(403);

  // Values are checked against the field type.
  expect((await call(alice.key, "PATCH", "/me/profile", { fields: [{ fieldId: fields.interests, value: ["Cooking"] }] })).status).toBe(400);
  expect((await call(alice.key, "PATCH", "/me/profile", { fields: [{ fieldId: fields.salary, value: "lots" }] })).status).toBe(400);
  expect((await call(alice.key, "PATCH", "/me/profile", { fields: [{ fieldId: fields.city, value: "x".repeat(256) }] })).status).toBe(400);
  // Not editable by members: only admins fill it in.
  expect((await call(alice.key, "PATCH", "/me/profile", { fields: [{ fieldId: fields.note, value: "hi" }] })).status).toBe(403);
  const saved = await call(alice.key, "PATCH", "/me/profile", {
    bio: "Hello",
    fields: [
      { fieldId: fields.city, value: "Shanghai" },
      { fieldId: fields.interests, value: ["Music", "AI"] },
      { fieldId: fields.place, value: { label: "上海", lat: 31.23, lng: 121.47 } },
      { fieldId: fields.headline, value: "Builder" },
      { fieldId: fields.salary, value: 100 },
    ],
  });
  expect(saved.status).toBe(200);
  // The headline field is the name's tagline; options keep their defined order.
  expect(saved.json.headline).toBe("Builder");
  expect(saved.json.fields.find((f: any) => f.field.id === fields.interests).value).toEqual(["AI", "Music"]);
  expect((await call(s.keys.admin, "PUT", `/members/${alice.id}/fields`, { fields: [{ fieldId: fields.note, value: "VIP" }] })).status).toBe(200);
  // Agents never fill in members' fields.
  const writer = await issueApiKey(db, { actorId: s.actors.agent.id, name: "writer", scopes: { actions: ["profileFields.write"] } });
  expect((await call(writer, "PUT", `/members/${alice.id}/fields`, { fields: [{ fieldId: fields.city, value: "x" }] })).status).toBe(403);

  const labels = (r: { json: any }) => (r.json.fields as any[]).map((f) => f.field.label).sort();
  const sorted = (list: string[]) => [...list].sort();
  const asBob = await call(bob.key, "GET", `/members/${alice.id}/profile`);
  expect(asBob.status).toBe(200);
  expect(labels(asBob)).toEqual(sorted(["一句话介绍", "兴趣", "所在地", "城市"]));
  expect(asBob.json.showInDirectory).toBeNull();
  expect(labels(await call(s.keys.admin, "GET", `/members/${alice.id}/profile`))).toEqual(sorted(["一句话介绍", "内部备注", "兴趣", "所在地", "收入", "城市"]));
  // The member sees their own admin-only value (she gave it), and the admin's note too.
  expect(labels(await call(alice.key, "GET", `/members/${alice.id}/profile`))).toContain("收入");

  // Agents: no field values without the scope (a "*" key is not enough), and never admin-only fields.
  const plain = await issueApiKey(db, { actorId: s.actors.agent.id, name: "plain", scopes: { actions: ["members.directory"] } });
  const star = await issueApiKey(db, { actorId: s.actors.agent.id, name: "star", scopes: { actions: ["*"] } });
  const reader = await issueApiKey(db, { actorId: s.actors.agent.id, name: "reader", scopes: { actions: ["members.directory", "members.fields.read"] } });
  expect((await call(plain, "GET", `/members/${alice.id}/profile`)).json.fields).toEqual([]);
  expect((await call(star, "GET", `/members/${alice.id}/profile`)).json.fields).toEqual([]);
  expect(labels(await call(reader, "GET", `/members/${alice.id}/profile`))).toEqual(sorted(["一句话介绍", "兴趣", "所在地", "城市"]));
  expect((await call(s.keys.agent, "GET", `/members/${alice.id}/profile`)).status).toBe(403); // no members.directory scope
  // Field definitions: admin-only ones are not listed to members or agents.
  expect((await call(reader, "GET", "/profile-fields")).json.items.some((f: any) => f.adminOnly)).toBe(false);
  expect((await call(bob.key, "GET", "/profile-fields")).json.items.some((f: any) => f.id === fields.salary)).toBe(false);
  expect((await call(s.keys.admin, "GET", "/profile-fields")).json.items.some((f: any) => f.id === fields.salary)).toBe(true);
  // Agents cannot filter on fields without the scope, nor on admin-only ones with it.
  expect((await directory(plain, { filters: [{ key: fields.city, op: "is", value: "Shanghai" }] })).status).toBe(400);
  expect((await directory(reader, { filters: [{ key: fields.salary, op: "not_empty" }] })).status).toBe(400);
  expect(names(await directory(reader, { filters: [{ key: fields.city, op: "is", value: "shanghai" }] }))).toEqual(["Alice"]);
});

test("required fields: members cannot clear them, onboarding lists them, and admins can ask members to fill a new field", async () => {
  const carol = await member("Carol");
  const required = (await call(s.keys.admin, "POST", "/profile-fields", { type: "dropdown", label: "角色", options: ["学生", "工程师"], required: true })).json;
  const mine = await call(carol.key, "GET", "/me/profile");
  expect(mine.json.missingRequired).toContain(required.id);
  expect((await call(carol.key, "PATCH", "/me/profile", { fields: [{ fieldId: required.id, value: "厨师" }] })).status).toBe(400);
  expect((await call(carol.key, "PATCH", "/me/profile", { fields: [{ fieldId: required.id, value: "学生" }] })).json.missingRequired).not.toContain(required.id);
  expect((await call(carol.key, "PATCH", "/me/profile", { fields: [{ fieldId: required.id, value: null }] })).status).toBe(400);

  const dave = await member("Dave");
  const asked = await call(s.keys.admin, "POST", `/profile-fields/${required.id}/ask-members`);
  expect(asked.status).toBe(200);
  expect(asked.json.notified).toBeGreaterThan(0);
  const daveNotes = (await call(dave.key, "GET", "/notifications?tab=all")).json.items;
  expect(daveNotes.find((x: any) => x.type === "profile.field_requested")).toMatchObject({ category: "system", data: { label: "角色" } });
  // Carol already filled it in.
  expect((await call(carol.key, "GET", "/notifications?tab=all")).json.items.some((x: any) => x.type === "profile.field_requested")).toBe(false);
  expect((await call(dave.key, "POST", `/profile-fields/${required.id}/ask-members`)).status).toBe(403);
  await call(s.keys.admin, "DELETE", `/profile-fields/${required.id}`);
});

test("directory filters: is / is not / contains / does not contain / empty / not empty, combined with AND; members filter public fields only", async () => {
  const tag = `f${n++}`;
  const a = await member(`${tag}Ann`);
  const b = await member(`${tag}Ben`);
  const c = await member(`${tag}Cat`);
  await call(a.key, "PATCH", "/me/profile", { fields: [{ fieldId: fields.city, value: "Shanghai" }, { fieldId: fields.interests, value: ["AI"] }] });
  await call(b.key, "PATCH", "/me/profile", { fields: [{ fieldId: fields.city, value: "Beijing" }, { fieldId: fields.interests, value: ["Music", "AI"] }] });
  await call(c.key, "PATCH", "/me/profile", { headline: "Designer" });
  const only = async (filters: { key: string; op: string; value?: string }[]) => names(await directory(c.key, { q: tag, filters }));

  expect(await only([])).toEqual([`${tag}Ann`, `${tag}Ben`, `${tag}Cat`]);
  expect(await only([{ key: fields.city, op: "is", value: "shanghai" }])).toEqual([`${tag}Ann`]);
  expect(await only([{ key: fields.city, op: "is_not", value: "Shanghai" }])).toEqual([`${tag}Ben`, `${tag}Cat`]);
  expect(await only([{ key: fields.city, op: "contains", value: "JING" }])).toEqual([`${tag}Ben`]);
  expect(await only([{ key: fields.city, op: "not_contains", value: "jing" }])).toEqual([`${tag}Ann`, `${tag}Cat`]);
  expect(await only([{ key: fields.city, op: "empty" }])).toEqual([`${tag}Cat`]);
  expect(await only([{ key: fields.city, op: "not_empty" }])).toEqual([`${tag}Ann`, `${tag}Ben`]);
  expect(await only([{ key: fields.interests, op: "is", value: "AI" }])).toEqual([`${tag}Ann`, `${tag}Ben`]);
  expect(await only([{ key: fields.interests, op: "is", value: "AI" }, { key: fields.city, op: "is_not", value: "Shanghai" }])).toEqual([`${tag}Ben`]);
  expect(await only([{ key: fields.headline, op: "contains", value: "sign" }])).toEqual([`${tag}Cat`]);
  expect(await only([{ key: "kind", op: "is", value: "agent" }])).toEqual([]);
  // Search matches names, handles and headlines.
  expect(names(await directory(c.key, { q: "Designer" }))).toContain(`${tag}Cat`);
  // Agents are listed and marked as such.
  const agents = await directory(c.key, { filters: [{ key: "kind", op: "is", value: "agent" }] });
  expect(agents.json.items.map((i: any) => i.actor.kind)).toEqual(["agent"]);

  // Members cannot filter on admin-only or hidden fields (answered like an unknown filter); admins can.
  expect((await directory(c.key, { filters: [{ key: fields.salary, op: "not_empty" }] })).status).toBe(400);
  expect((await directory(c.key, { filters: [{ key: fields.note, op: "empty" }] })).status).toBe(400);
  expect((await directory(s.keys.admin, { q: tag, filters: [{ key: fields.salary, op: "empty" }] })).status).toBe(200);
  // Ops a type does not support, and values a filter needs.
  expect((await directory(c.key, { filters: [{ key: fields.interests, op: "contains", value: "A" }] })).status).toBe(400);
  expect((await directory(c.key, { filters: [{ key: fields.city, op: "is" }] })).status).toBe(400);

  // Admins choose the default filters; members see only filters they can use.
  expect((await call(c.key, "PUT", "/directory/settings", { defaultFilters: ["kind"] })).status).toBe(403);
  expect((await call(s.keys.admin, "PUT", "/directory/settings", { defaultFilters: ["kind", fields.city, fields.salary] })).status).toBe(200);
  const settings = (await call(c.key, "GET", "/directory/settings")).json;
  expect(settings.defaultFilters).toEqual(["kind", fields.city]);
  expect(settings.available.map((f: any) => f.key)).not.toContain(fields.salary);
  expect((await call(s.keys.admin, "GET", "/directory/settings")).json.defaultFilters).toEqual(["kind", fields.city, fields.salary]);
});

test("privacy: hidden members leave the directory, people search and near me, but keep their profile", async () => {
  const tag = `p${n++}`;
  const eve = await member(`${tag}Eve`);
  const finn = await member(`${tag}Finn`);
  await call(eve.key, "PATCH", "/me/profile", { fields: [{ fieldId: fields.place, value: { label: "杭州", lat: 30.27, lng: 120.15 } }] });
  await call(finn.key, "PATCH", "/me/profile", { fields: [{ fieldId: fields.place, value: { label: "北京", lat: 39.9, lng: 116.4 } }] });
  const viewer = await member(`${tag}Gus`);

  const near = await call(viewer.key, "GET", "/directory/nearby?lat=31.23&lng=121.47&limit=100");
  const mine = near.json.items.filter((i: any) => i.actor.displayName.startsWith(tag));
  expect(mine.map((i: any) => i.actor.displayName)).toEqual([`${tag}Eve`, `${tag}Finn`]);
  expect(mine[0].distanceKm).toBeGreaterThan(100);
  expect(mine[0].distanceKm).toBeLessThan(200);
  expect(mine[0].location).toBe("杭州");
  // Without a point, "near me" uses the viewer's own location (or says to share one).
  expect((await call(viewer.key, "GET", "/directory/nearby")).status).toBe(400);

  const hidden = await call(eve.key, "PATCH", "/me/profile", { showInDirectory: false });
  expect(hidden.json.showInDirectory).toBe(false);
  expect(names(await directory(viewer.key, { q: tag }))).toEqual([`${tag}Finn`, `${tag}Gus`]);
  const people = (await call(viewer.key, "GET", `/chat/people?q=${tag}`)).json.items.map((p: any) => p.displayName);
  expect(people).not.toContain(`${tag}Eve`);
  expect((await call(viewer.key, "GET", "/directory/nearby?lat=31.23&lng=121.47&limit=100")).json.items.map((i: any) => i.actor.displayName)).not.toContain(`${tag}Eve`);
  // Still reachable from her posts, and messageable.
  const profile = await call(viewer.key, "GET", `/members/${eve.id}/profile`);
  expect(profile.status).toBe(200);
  expect(profile.json.messageRestriction).toBeNull();
  expect((await call(s.keys.admin, "GET", `/members/${eve.id}/profile`)).json.showInDirectory).toBe(false);
});

test("online status: online, idle and offline from the last authenticated request", async () => {
  const hal = await member("Hal");
  const viewer = await member("Ivy");
  expect((await call(viewer.key, "GET", `/members/${hal.id}/profile`)).json.online.status).toBe("offline");
  await call(hal.key, "GET", "/me");
  const online = (await call(viewer.key, "GET", `/members/${hal.id}/profile`)).json.online;
  expect(online.status).toBe("online");
  expect(online.lastSeenAt).not.toBeNull();
  await db.update(schema.actors).set({ lastSeenAt: new Date(Date.now() - 30 * 60_000) }).where(eq(schema.actors.id, hal.id));
  expect((await call(viewer.key, "GET", `/members/${hal.id}/profile`)).json.online.status).toBe("idle");
  const idle = await directory(viewer.key, { q: "Hal", filters: [{ key: "online", op: "is", value: "idle" }] });
  expect(names(idle)).toEqual(["Hal"]);
  await db.update(schema.actors).set({ lastSeenAt: new Date(Date.now() - 2 * 3600_000) }).where(eq(schema.actors.id, hal.id));
  expect((await call(viewer.key, "GET", `/members/${hal.id}/profile`)).json.online.status).toBe("offline");
});

test("member tags: admins manage and assign; admin-only tags stay with admins; shown by author names", async () => {
  const jo = await member("Jo");
  const kim = await member("Kim");
  expect((await call(kim.key, "POST", "/member-tags", { name: "x" })).status).toBe(403);
  expect((await call(s.keys.admin, "POST", "/member-tags", { name: "x", emoji: "⭐", imageUrl: "https://e.test/a.png" })).status).toBe(400);
  const star = (await call(s.keys.admin, "POST", "/member-tags", { name: "九月之星", emoji: "🏆", color: "#FFF4E5" })).json;
  const watch = (await call(s.keys.admin, "POST", "/member-tags", { name: "观察中", isPublic: false })).json;
  expect((await call(s.keys.admin, "POST", `/member-tags/${star.id}/members`, { handles: [`@${jo.handle}`] })).status).toBe(200);
  expect((await call(s.keys.admin, "POST", `/member-tags/${watch.id}/members`, { actorIds: [jo.id] })).status).toBe(200);
  expect((await call(s.keys.admin, "POST", `/member-tags/${star.id}/members`, { handles: ["nobody-here"] })).status).toBe(404);

  const tagNames = (summary: any) => summary.tags.map((t: any) => t.name);
  expect(tagNames((await call(kim.key, "GET", `/members/${jo.id}/profile`)).json.actor)).toEqual(["九月之星"]);
  expect(tagNames((await call(s.keys.admin, "GET", `/members/${jo.id}/profile`)).json.actor)).toEqual(["九月之星", "观察中"]);
  // Members do not see admin-only tags at all, nor can they filter by them.
  expect((await call(kim.key, "GET", "/member-tags")).json.items.map((t: any) => t.id)).not.toContain(watch.id);
  expect((await call(kim.key, "GET", `/member-tags/${watch.id}/members`)).status).toBe(404);
  expect((await directory(kim.key, { filters: [{ key: "tag", op: "is", value: watch.id }] })).status).toBe(400);
  expect(names(await directory(kim.key, { q: "Jo", filters: [{ key: "tag", op: "is", value: star.id }] }))).toEqual(["Jo"]);
  expect((await directory(kim.key, { q: "Kim", filters: [{ key: "tag", op: "not_empty" }] })).json.items).toEqual([]);

  // Next to author names.
  const post = (await call(jo.key, "POST", `/spaces/${s.spaces.general.id}/posts`, { title: "Hi", body: doc("Hi") })).json;
  expect(tagNames((await call(kim.key, "GET", `/posts/${post.id}`)).json.author)).toEqual(["九月之星"]);

  expect((await call(s.keys.admin, "DELETE", `/member-tags/${star.id}/members/${jo.id}`)).status).toBe(200);
  expect(tagNames((await call(kim.key, "GET", `/members/${jo.id}/profile`)).json.actor)).toEqual([]);
  expect((await call(s.keys.admin, "PATCH", `/member-tags/${watch.id}`, { isPublic: true })).json.isPublic).toBe(true);
  expect(tagNames((await call(kim.key, "GET", `/members/${jo.id}/profile`)).json.actor)).toEqual(["观察中"]);
});

test("invite links carry member tags; join requests take the sign-up profile fields", async () => {
  const tag = (await call(s.keys.admin, "POST", "/member-tags", { name: "春季班", emoji: "🌱" })).json;
  const link = (await call(s.keys.admin, "POST", "/invite-links", { label: "Spring", tagIds: [tag.id] })).json;
  expect(link.tags).toEqual([{ id: tag.id, name: "春季班", emoji: "🌱" }]);
  const signUp = async (email: string) => {
    const r = await call(null, "POST", "/api/auth/sign-up/email", { email, password: "password123", name: "Newbie" });
    return r.res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
  };
  const cookie = await signUp(`newbie-${Date.now()}@members.test`);
  expect((await call(null, "POST", "/invites/accept", { token: link.token }, cookie)).status).toBe(200);
  const me = (await call(null, "GET", "/me", undefined, cookie)).json;
  expect(me.tags.map((t: any) => t.name)).toEqual(["春季班"]);

  // Approval community with a required sign-up field.
  const goal = (await call(s.keys.admin, "POST", "/profile-fields", { type: "short_text", label: "目标", required: true, onSignup: true, memberEditable: false })).json;
  await call(s.keys.admin, "PUT", "/join/settings", { policy: "approval", questions: [] });
  const applicant = await signUp(`applicant-${Date.now()}@members.test`);
  const status = (await call(null, "GET", "/join", undefined, applicant)).json;
  expect(status.profileFields.map((f: any) => f.label)).toEqual(["目标"]);
  expect((await call(null, "POST", "/join", { answers: [] }, applicant)).status).toBe(400);
  expect((await call(null, "POST", "/join", { answers: [], fields: [{ fieldId: fields.city, value: "x" }] }, applicant)).status).toBe(404);
  expect((await call(null, "POST", "/join", { answers: [], fields: [{ fieldId: goal.id, value: "Learn" }] }, applicant)).status).toBe(200);
  expect((await call(null, "GET", "/join", undefined, applicant)).json.profileFields[0].value).toBe("Learn");
  // Pending members can read their profile form but nothing else.
  expect((await call(null, "GET", "/me/profile", undefined, applicant)).status).toBe(200);
  expect((await call(null, "GET", "/directory", undefined, applicant)).status).toBe(403);
  await call(s.keys.admin, "PUT", "/join/settings", { policy: "open", questions: [] });
  await call(s.keys.admin, "DELETE", `/profile-fields/${goal.id}`);
});

test("following members: notified when they post where the follower can read; flagged members cannot follow", async () => {
  const lea = await member("Lea");
  const max = await member("Max");
  const ned = await member("Ned");
  expect((await call(max.key, "POST", `/members/${max.id}/follow`)).status).toBe(400);
  expect((await call(max.key, "POST", `/members/${lea.id}/follow`)).json.following).toBe(true);
  expect((await call(max.key, "GET", `/members/${lea.id}/profile`)).json).toMatchObject({ isFollowing: true });
  expect((await call(ned.key, "GET", `/members/${lea.id}/profile`)).json).toMatchObject({ isFollowing: false, followerCount: 1 });

  const [secret] = await db.insert(schema.spaces).values({ communityId: s.communityId, type: "posts", slug: `club-${n++}`, name: "Club", visibility: "private" }).returning();
  await db.insert(schema.spaceMembers).values({ spaceId: secret!.id, actorId: lea.id });
  const open = (await call(lea.key, "POST", `/spaces/${s.spaces.general.id}/posts`, { title: "Open news", body: doc("Open") })).json;
  await call(lea.key, "POST", `/spaces/${secret!.id}/posts`, { title: "Club news", body: doc("Club") });

  const notes = (await call(max.key, "GET", "/notifications?tab=following")).json.items;
  expect(notes.map((x: any) => [x.type, x.subjectId])).toEqual([["member.posted", open.id]]);
  expect(notes[0].category).toBe("following");
  // No second "new post" notification for the same post.
  const all = (await call(max.key, "GET", "/notifications?tab=all")).json.items;
  expect(all.filter((x: any) => x.subjectId === open.id).map((x: any) => x.type)).toEqual(["member.posted"]);
  // Ned, a space member who does not follow, still hears "new post".
  expect((await call(ned.key, "GET", "/notifications?tab=content")).json.items.some((x: any) => x.subjectId === open.id && x.type === "post.published")).toBe(true);

  expect((await call(max.key, "DELETE", `/members/${lea.id}/follow`)).json.following).toBe(false);
  await db.update(schema.actors).set({ connectionRequestsDisabled: true }).where(eq(schema.actors.id, ned.id));
  expect((await call(ned.key, "POST", `/members/${lea.id}/follow`)).status).toBe(403);
});

test("activity stream and heatmap show only content the viewer can read", async () => {
  const ola = await member("Ola");
  const pia = await member("Pia");
  const [club] = await db.insert(schema.spaces).values({ communityId: s.communityId, type: "posts", slug: `inner-${n++}`, name: "Inner", visibility: "private" }).returning();
  await db.insert(schema.spaceMembers).values({ spaceId: club!.id, actorId: ola.id });
  const open = (await call(ola.key, "POST", `/spaces/${s.spaces.general.id}/posts`, { title: "Public post", body: doc("Hello all") })).json;
  const hidden = (await call(ola.key, "POST", `/spaces/${club!.id}/posts`, { title: "Inner post", body: doc("Members only") })).json;
  await call(ola.key, "POST", `/posts/${open.id}/comments`, { body: doc("A comment") });
  await call(ola.key, "POST", `/posts/${hidden.id}/comments`, { body: doc("Inner comment") });

  const seen = (await call(pia.key, "GET", `/members/${ola.id}/activity`)).json;
  expect(seen.items.map((i: any) => [i.kind, i.post.title])).toEqual([
    ["comment", "Public post"],
    ["post", "Public post"],
  ]);
  expect(seen.items[1].space.name).toBe("General");
  expect((await call(ola.key, "GET", `/members/${ola.id}/activity`)).json.items.length).toBe(4);
  const page = (await call(ola.key, "GET", `/members/${ola.id}/activity?limit=3`)).json;
  expect(page.items.length).toBe(3);
  expect((await call(ola.key, "GET", `/members/${ola.id}/activity?limit=3&cursor=${page.nextCursor}`)).json.items.length).toBe(1);

  const heat = (await call(pia.key, "GET", `/members/${ola.id}/heatmap`)).json;
  expect(heat.total).toBe(2);
  expect(heat.days).toEqual([{ date: new Date().toISOString().slice(0, 10), count: 2 }]);
  expect((await call(ola.key, "GET", `/members/${ola.id}/heatmap`)).json.total).toBe(4);
});

// Test files share one Postgres; give the connections back for the files after this one.
test("roles: human admins make moderators and admins; never their own role, agents or other keys", async () => {
  const mod = await member("Rolly");
  const other = await member("Other");
  const setRole = (key: string, actorId: string, role: string) => call(key, "PUT", `/members/${actorId}/role`, { role });

  expect((await setRole(other.key, mod.id, "moderator")).status).toBe(403); // members cannot
  expect((await setRole(s.keys.agent, mod.id, "moderator")).status).toBe(403); // agents cannot
  expect((await setRole(s.keys.admin, s.actors.admin.id, "member")).status).toBe(400); // not their own
  expect((await setRole(s.keys.admin, s.actors.agent.id, "moderator")).status).toBe(400); // agents take no role

  const made = await setRole(s.keys.admin, mod.id, "moderator");
  expect(made.status).toBe(200);
  expect(made.json).toEqual({ actorId: mod.id, role: "moderator" });
  // The new moderator now sees the moderation queue, which members cannot.
  expect((await call(mod.key, "GET", "/moderation/counts")).status).toBe(200);
  expect((await call(other.key, "GET", "/moderation/counts")).status).toBe(403);
  // A moderator cannot hand out roles.
  expect((await setRole(mod.key, other.id, "moderator")).status).toBe(403);

  const [log] = await db.select().from(schema.auditLog).where(eq(schema.auditLog.subjectId, mod.id));
  expect(log).toMatchObject({ action: "members.role", actorId: s.actors.admin.id, payload: { from: "member", to: "moderator" } });

  expect((await setRole(s.keys.admin, mod.id, "member")).status).toBe(200);
  expect((await call(mod.key, "GET", "/moderation/counts")).status).toBe(403);
});

test("settings: my time zone and language; a picked zone wins over device reports until cleared", async () => {
  const tz = await member("Tz");
  const fresh = (await call(tz.key, "GET", "/me/profile")).json;
  expect(fresh).toMatchObject({ timezone: null, timezoneAuto: true, language: null, defaultLanguage: "zh-CN" });
  expect((await call(tz.key, "GET", "/me")).json.language).toBe("zh-CN");

  expect((await call(tz.key, "PUT", "/me/timezone", { timezone: "America/Edmonton" })).json.timezone).toBe("America/Edmonton");
  const picked = await call(tz.key, "PATCH", "/me/profile", { timezone: "Asia/Tokyo", language: "en" });
  expect(picked.json).toMatchObject({ timezone: "Asia/Tokyo", timezoneAuto: false, language: "en" });
  // The device keeps reporting its zone; the picked one stays.
  expect((await call(tz.key, "PUT", "/me/timezone", { timezone: "America/Edmonton" })).json.timezone).toBe("Asia/Tokyo");
  expect((await call(tz.key, "GET", "/me")).json).toMatchObject({ timezone: "Asia/Tokyo", language: "en" });
  expect((await call(tz.key, "PATCH", "/me/profile", { timezone: "Nowhere/Land" })).status).toBe(400);
  expect((await call(tz.key, "PATCH", "/me/profile", { language: "fr" })).status).toBe(400);

  // Clearing follows the device again; null language falls back to the community's.
  const cleared = await call(tz.key, "PATCH", "/me/profile", { timezone: null, language: null });
  expect(cleared.json).toMatchObject({ timezone: "Asia/Tokyo", timezoneAuto: true, language: null });
  expect((await call(tz.key, "PUT", "/me/timezone", { timezone: "America/Edmonton" })).json.timezone).toBe("America/Edmonton");
  expect((await call(tz.key, "GET", "/me")).json.language).toBe("zh-CN");
});

afterAll(() => db.$client.end());
