import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { issueApiKey, purgeDeletedSpaces } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** Space type boundaries (#4): who gets in and out of open, private and secret spaces, and where secret spaces must not leak. */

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

async function mcpTool(key: string, name: string, args: unknown) {
  const res = await app.fetch(
    new Request("http://test/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  const out = (await res.json()) as any;
  return { isError: !!out.result?.isError, text: String(out.result?.content?.[0]?.text ?? "") };
}

const doc = (text: string, ...mentions: { id: string; label: string }[]) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text }, ...mentions.map((attrs) => ({ type: "mention", attrs }))] }],
});

/** A member of the seeded community with an all-actions key. */
async function member(name: string) {
  const [actor] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", handle: `${name}${n++}`, displayName: name, userId: null })
    .returning();
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

const createSpace = async (body: Record<string, unknown>) => {
  const res = await call(admin, "POST", "/spaces", { name: `Space ${n++}`, ...body });
  expect(res.status).toBe(200);
  return res.json;
};
const sidebar = async (key: string) => (await call(key, "GET", "/spaces")).json;

beforeAll(async () => {
  s = await seed(db, `spaces-${Date.now()}`);
  admin = s.keys.admin;
});

test("open spaces: join, leave and rejoin by yourself, also after being removed", async () => {
  const bob = await member("bob");
  const space = await createSpace({ visibility: "open" });
  expect(space).toMatchObject({ visibility: "open", isMember: true, memberRole: "admin", canView: true, lock: null });

  expect((await call(bob.key, "GET", `/spaces/${space.id}/posts`)).status).toBe(200);
  expect((await call(bob.key, "POST", `/spaces/${space.id}/join`)).status).toBe(200);
  expect((await call(bob.key, "POST", `/spaces/${space.id}/leave`)).status).toBe(200);
  expect((await call(bob.key, "POST", `/spaces/${space.id}/join`)).status).toBe(200);
  expect((await call(admin, "DELETE", `/spaces/${space.id}/members/${bob.id}`)).status).toBe(200);
  expect((await call(bob.key, "POST", `/spaces/${space.id}/join`)).status).toBe(200);
  expect((await call(bob.key, "GET", `/spaces/${space.id}`)).json).toMatchObject({ isMember: true, canWrite: true });
});

test("private spaces: a lock screen, and only requests, admins, access groups or invite links let people in", async () => {
  const bob = await member("bob");
  const space = await createSpace({ visibility: "private", description: "Founders share numbers here." });

  // Lock screen: name, description and what to do, but no content.
  const locked = await call(bob.key, "GET", `/spaces/${space.id}`);
  expect(locked.json).toMatchObject({ canView: false, isMember: false, description: "Founders share numbers here.", lock: { joinMode: "request", request: null } });
  expect(locked.json.lock.contacts.map((c: any) => c.id)).toEqual([s.actors.admin.id]);
  expect((await call(bob.key, "GET", `/spaces/${space.id}/posts`)).status).toBe(403);
  expect((await call(bob.key, "POST", `/spaces/${space.id}/join`)).status).toBe(403);

  // Asking and taking it back.
  expect((await call(bob.key, "POST", `/spaces/${space.id}/join-requests`, {})).json.status).toBe("pending");
  expect((await call(bob.key, "GET", `/spaces/${space.id}`)).json.lock.request.status).toBe("pending");
  expect((await call(bob.key, "DELETE", `/spaces/${space.id}/join-requests/mine`)).status).toBe(200);
  expect((await call(bob.key, "DELETE", `/spaces/${space.id}/join-requests/mine`)).status).toBe(409);

  // Only human admins add people: not members, not agents.
  const carol = await member("carol");
  expect((await call(carol.key, "POST", `/spaces/${space.id}/members`, { actorIds: [bob.id] })).status).toBe(403);
  const agentKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "ops", scopes: { actions: ["spaces.*"] } });
  expect((await call(agentKey, "POST", `/spaces/${space.id}/members`, { actorIds: [bob.id] })).status).toBe(403);
  expect((await call(admin, "POST", `/spaces/${space.id}/members`, { actorIds: [bob.id] })).status).toBe(200);
  expect((await call(bob.key, "GET", `/spaces/${space.id}/posts`)).status).toBe(200);
  expect((await call(bob.key, "GET", "/notifications")).json.items[0]).toMatchObject({ type: "space.added", subjectId: space.id });

  // Leaving or being removed: no way back by yourself.
  expect((await call(bob.key, "POST", `/spaces/${space.id}/leave`)).status).toBe(200);
  expect((await call(bob.key, "POST", `/spaces/${space.id}/join`)).status).toBe(403);
  await call(admin, "POST", `/spaces/${space.id}/members`, { actorIds: [bob.id] });
  expect((await call(admin, "DELETE", `/spaces/${space.id}/members/${bob.id}`)).status).toBe(200);
  expect((await call(bob.key, "POST", `/spaces/${space.id}/join`)).status).toBe(403);
  expect((await call(bob.key, "GET", `/spaces/${space.id}/posts`)).status).toBe(403);

  // A space admin (not community staff) can manage its members too.
  await call(admin, "POST", `/spaces/${space.id}/members`, { actorIds: [carol.id], role: "admin" });
  expect((await call(carol.key, "POST", `/spaces/${space.id}/members`, { actorIds: [bob.id] })).status).toBe(200);
  expect((await call(carol.key, "DELETE", `/spaces/${space.id}/members/${bob.id}`)).status).toBe(200);

  // An access group gets people in; that access cannot be left or removed by hand.
  const group = (await call(admin, "POST", "/access-groups", { name: `Founders ${n++}`, spaceIds: [space.id] })).json;
  await call(admin, "POST", `/access-groups/${group.id}/members`, { actorIds: [bob.id] });
  expect((await call(bob.key, "GET", `/spaces/${space.id}`)).json).toMatchObject({ isMember: true, canView: true, lock: null });
  expect((await call(bob.key, "POST", `/spaces/${space.id}/leave`)).status).toBe(403);
  expect((await call(admin, "DELETE", `/spaces/${space.id}/members/${bob.id}`)).status).toBe(409);

  // Turning requests off: the lock screen says to contact an admin, and requests are refused.
  await call(admin, "PATCH", `/spaces/${space.id}`, { acceptsJoinRequests: false });
  const dave = await member("dave");
  expect((await call(dave.key, "GET", `/spaces/${space.id}`)).json.lock.joinMode).toBe("contact_admin");
  expect((await call(dave.key, "POST", `/spaces/${space.id}/join-requests`, {})).status).toBe(403);
});

test("secret spaces do not leak to non-members: sidebar, lock screen, posts, comments, feed, mentions, notifications, MCP", async () => {
  const bob = await member("bob"); // outsider
  const carol = await member("carol"); // inside
  const dave = await member("dave"); // inside, later removed
  const opsGroup = (await call(admin, "POST", "/space-groups", { name: `Hidden ops ${n++}` })).json;
  const space = await createSpace({ visibility: "secret", name: "War room", groupId: opsGroup.id, description: "Top secret" });
  await call(admin, "POST", `/spaces/${space.id}/members`, { actorIds: [carol.id, dave.id] });

  const post = (await call(carol.key, "POST", `/spaces/${space.id}/posts`, { title: "Plans", body: doc("hi ", { id: bob.id, label: "bob" }, { id: dave.id, label: "dave" }) })).json;
  const comment = (await call(carol.key, "POST", `/posts/${post.id}/comments`, { body: doc("also ", { id: bob.id, label: "bob" }) })).json;
  expect(comment.id).toBeDefined();

  // The answer for a secret space is the same as for one that does not exist.
  const missing = crypto.randomUUID();
  const notFound = (await call(bob.key, "GET", `/spaces/${missing}`)).json;
  const same = async (res: Promise<{ status: number; json: any }>) => {
    const r = await res;
    expect(r.status).toBe(404);
    expect(r.json.message).toBe(notFound.message);
  };
  await same(call(bob.key, "GET", `/spaces/${space.id}`));
  await same(call(bob.key, "GET", `/spaces/${space.id}/posts`));
  await same(call(bob.key, "GET", `/spaces/${space.id}/members`));
  await same(call(bob.key, "POST", `/spaces/${space.id}/join`));
  await same(call(bob.key, "POST", `/spaces/${space.id}/join-requests`, {}));
  await same(call(bob.key, "GET", `/spaces/${space.id}/join-requests/mine`));
  await same(call(bob.key, "DELETE", `/spaces/${space.id}/join-requests/mine`));
  await same(call(bob.key, "POST", `/spaces/${space.id}/members`, { actorIds: [bob.id] }));
  for (const r of [
    call(bob.key, "GET", `/posts/${post.id}`),
    call(bob.key, "GET", `/posts/${post.id}/comments`),
    call(bob.key, "POST", `/posts/${post.id}/comments`, { body: doc("let me in") }),
    call(bob.key, "POST", "/reactions", { subjectType: "post", subjectId: post.id, emoji: "👍" }),
    call(bob.key, "POST", "/reactions", { subjectType: "comment", subjectId: comment.id, emoji: "👍" }),
  ]) {
    expect((await r).status).toBe(404);
  }

  // Sidebar: neither the space nor the group that only holds it.
  const bar = await sidebar(bob.key);
  expect(bar.spaces.map((x: any) => x.id)).not.toContain(space.id);
  expect(bar.groups.map((g: any) => g.id)).not.toContain(opsGroup.id);
  expect(JSON.stringify(bar)).not.toContain("War room");
  expect(JSON.stringify(bar)).not.toContain("Hidden ops");
  const inside = await sidebar(carol.key);
  expect(inside.spaces.find((x: any) => x.id === space.id)).toMatchObject({ isMember: true, inSidebar: true });
  expect(inside.groups.map((g: any) => g.id)).toContain(opsGroup.id);

  // Feed and notifications: the mention of the outsider reached nobody; the member was told.
  expect((await call(bob.key, "GET", "/feed")).json.items.map((p: any) => p.id)).not.toContain(post.id);
  expect((await call(bob.key, "GET", "/notifications")).json.items).toEqual([]);
  const daveNotes = (await call(dave.key, "GET", "/notifications")).json.items;
  expect(daveNotes.map((x: any) => x.type)).toContain("post.mentioned");

  // Once removed, earlier notifications from the space disappear too.
  await call(admin, "DELETE", `/spaces/${space.id}/members/${dave.id}`);
  expect((await call(dave.key, "GET", "/notifications")).json.items.filter((x: any) => x.subjectId === post.id)).toEqual([]);
  expect((await call(dave.key, "GET", "/feed")).json.items.map((p: any) => p.id)).not.toContain(post.id);

  // Agents: an API key naming the space grants no access, over REST or MCP.
  const agentKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "reader", scopes: { actions: ["*"], spaceIds: [space.id, s.spaces.general.id] } });
  expect((await call(agentKey, "GET", `/posts/${post.id}`)).status).toBe(404);
  expect(JSON.stringify((await call(agentKey, "GET", "/spaces")).json)).not.toContain("War room");
  const listed = await mcpTool(agentKey, "spaces_list", {});
  expect(listed.isError).toBe(false);
  expect(listed.text).not.toContain("War room");
  const fetched = await mcpTool(agentKey, "posts_get", { postId: post.id });
  expect(fetched).toMatchObject({ isError: true });
  expect(fetched.text).toContain("NOT_FOUND");
  expect(fetched.text).not.toContain("Plans");
  expect((await mcpTool(agentKey, "comments_list", { postId: post.id })).isError).toBe(true);
  expect((await mcpTool(agentKey, "spaces_get", { spaceId: space.id })).text).not.toContain("Top secret");
  expect((await mcpTool(agentKey, "feed_home", {})).text).not.toContain("Plans");

  // Community staff can see it.
  expect((await call(admin, "GET", `/posts/${post.id}`)).status).toBe(200);
});

test("mentions in private spaces reach space members only; actors from other communities are never notified", async () => {
  const bob = await member("bob");
  const carol = await member("carol");
  const space = await createSpace({ visibility: "private" });
  await call(admin, "POST", `/spaces/${space.id}/members`, { actorIds: [carol.id] });
  await call(admin, "POST", `/spaces/${space.id}/posts`, { body: doc("hey ", { id: bob.id, label: "bob" }, { id: carol.id, label: "carol" }) });
  expect((await call(bob.key, "GET", "/notifications")).json.items).toEqual([]);
  expect((await call(carol.key, "GET", "/notifications")).json.items.map((x: any) => x.type)).toContain("post.mentioned");

  // Open spaces: any member of the community can be mentioned, but not someone elsewhere.
  const other = await seed(db, `spaces-other-${Date.now()}`);
  await call(admin, "POST", `/spaces/${s.spaces.general.id}/posts`, { body: doc("hey ", { id: bob.id, label: "bob" }, { id: other.actors.member.id, label: "mia" }) });
  expect((await call(bob.key, "GET", "/notifications")).json.items.map((x: any) => x.type)).toEqual(["post.mentioned"]);
  expect((await call(other.keys.member, "GET", "/notifications")).json.items).toEqual([]);
});

test("sidebar placement is separate from access: hidden spaces, hidden space groups, joined-only", async () => {
  const bob = await member("bob");
  const hidden = await createSpace({ visibility: "open", hiddenFromSidebar: true });
  const group = (await call(admin, "POST", "/space-groups", { name: `Cohort ${n++}`, hideFromNonMembers: true })).json;
  const cohort = await createSpace({ visibility: "open", groupId: group.id });

  let bar = await sidebar(bob.key);
  expect(bar.spaces.find((x: any) => x.id === hidden.id)).toMatchObject({ inSidebar: false, hiddenFromSidebar: true });
  expect((await call(bob.key, "GET", `/spaces/${hidden.id}/posts`)).status).toBe(200); // still reachable by link
  expect(bar.groups.find((g: any) => g.id === group.id)).toMatchObject({ inSidebar: false });
  expect(bar.spaces.find((x: any) => x.id === cohort.id).inSidebar).toBe(false);
  await call(bob.key, "POST", `/spaces/${cohort.id}/join`);
  bar = await sidebar(bob.key);
  expect(bar.groups.find((g: any) => g.id === group.id).inSidebar).toBe(true);
  expect(bar.spaces.find((x: any) => x.id === cohort.id).inSidebar).toBe(true);

  // Joined-only sidebar, a community setting for admins.
  expect((await call(bob.key, "PUT", "/sidebar-settings", { joinedOnly: true })).status).toBe(403);
  expect((await call(admin, "PUT", "/sidebar-settings", { joinedOnly: true })).status).toBe(200);
  bar = await sidebar(bob.key);
  expect(bar.sidebarJoinedOnly).toBe(true);
  expect(bar.spaces.find((x: any) => x.id === cohort.id).inSidebar).toBe(true);
  expect(bar.spaces.find((x: any) => x.id === s.spaces.general.id).inSidebar).toBe(false); // bob never joined it
  await call(admin, "PUT", "/sidebar-settings", { joinedOnly: false });
});

test("deleted spaces vanish, can be restored for 30 days, then are purged", async () => {
  const bob = await member("bob");
  const space = await createSpace({ visibility: "open" });
  await call(bob.key, "POST", `/spaces/${space.id}/join`);
  const post = (await call(bob.key, "POST", `/spaces/${space.id}/posts`, { body: doc("before") })).json;

  expect((await call(bob.key, "DELETE", `/spaces/${space.id}`)).status).toBe(403);
  const deleted = await call(admin, "DELETE", `/spaces/${space.id}`);
  expect(deleted.status).toBe(200);
  expect((await sidebar(bob.key)).spaces.map((x: any) => x.id)).not.toContain(space.id);
  expect((await call(bob.key, "GET", `/spaces/${space.id}`)).status).toBe(404);
  expect((await call(bob.key, "GET", `/posts/${post.id}`)).status).toBe(404);
  expect((await call(bob.key, "GET", "/feed")).json.items.map((p: any) => p.id)).not.toContain(post.id);
  expect((await call(admin, "GET", `/spaces/${space.id}`)).status).toBe(404);
  expect((await call(bob.key, "GET", "/deleted-spaces")).status).toBe(403);
  expect((await call(admin, "GET", "/deleted-spaces")).json.items.map((x: any) => x.id)).toContain(space.id);

  const restored = await call(admin, "POST", `/spaces/${space.id}/restore`);
  expect(restored.status).toBe(200);
  expect((await call(bob.key, "GET", `/posts/${post.id}`)).status).toBe(200);
  expect((await call(bob.key, "GET", `/spaces/${space.id}`)).json.isMember).toBe(true);

  // Past the window: not restorable, and the worker removes it.
  await call(admin, "DELETE", `/spaces/${space.id}`);
  await db.update(schema.spaces).set({ deletedAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(schema.spaces.id, space.id));
  expect((await call(admin, "GET", "/deleted-spaces")).json.items.map((x: any) => x.id)).not.toContain(space.id);
  expect((await call(admin, "POST", `/spaces/${space.id}/restore`)).status).toBe(404);
  expect(await purgeDeletedSpaces(db)).toBeGreaterThanOrEqual(1);
  expect(await db.select().from(schema.posts).where(eq(schema.posts.id, post.id))).toEqual([]);
});

test("admins manage spaces and groups: create, edit, reorder, move (with dynamic access groups), delete groups", async () => {
  const bob = await member("bob");
  const a = (await call(admin, "POST", "/space-groups", { name: `A ${n++}` })).json;
  const b = (await call(admin, "POST", "/space-groups", { name: `B ${n++}` })).json;
  expect((await call(bob.key, "POST", "/space-groups", { name: "Nope" })).status).toBe(403);
  const one = await createSpace({ visibility: "private", groupId: a.id, name: "One" });
  const two = await createSpace({ visibility: "private", groupId: a.id, name: "One" });
  expect(two.slug).toBe(`${one.slug}-2`);

  const edited = await call(admin, "PATCH", `/spaces/${two.id}`, { name: "Two", emoji: "🚀", description: "Second" });
  expect(edited.json).toMatchObject({ name: "Two", emoji: "🚀", description: "Second" });
  expect((await call(bob.key, "PATCH", `/spaces/${two.id}`, { name: "Mine" })).status).toBe(403);

  expect((await call(admin, "PUT", "/spaces/order", { groupId: a.id, spaceIds: [two.id, one.id] })).status).toBe(200);
  let bar = await sidebar(admin);
  expect(bar.spaces.filter((x: any) => x.groupId === a.id).map((x: any) => x.id)).toEqual([two.id, one.id]);
  expect((await call(admin, "PUT", "/space-groups/order", { spaceGroupIds: [b.id, a.id] })).status).toBe(200);
  bar = await sidebar(admin);
  expect(bar.groups.map((g: any) => g.id).indexOf(b.id)).toBeLessThan(bar.groups.map((g: any) => g.id).indexOf(a.id));

  // Group B is granted dynamically by an access group: moving a space in gives access, moving it out takes it away.
  const pass = (await call(admin, "POST", "/access-groups", { name: `Pass ${n++}`, spaceGroupIds: [b.id] })).json;
  await call(admin, "POST", `/access-groups/${pass.id}/members`, { actorIds: [bob.id] });
  await call(admin, "PATCH", `/spaces/${one.id}`, { groupId: b.id });
  expect((await call(bob.key, "GET", `/spaces/${one.id}`)).json.isMember).toBe(true);
  await call(admin, "PUT", "/spaces/order", { groupId: a.id, spaceIds: [one.id, two.id] });
  expect((await call(bob.key, "GET", `/spaces/${one.id}`)).json.isMember).toBe(false);
  const history = (await call(bob.key, "GET", "/me/access")).json.history;
  expect(history.some((h: any) => h.lost.some((x: any) => x.id === one.id))).toBe(true);

  expect((await call(admin, "PATCH", `/space-groups/${a.id}`, { name: "Renamed", hideFromNonMembers: true })).json).toMatchObject({ name: "Renamed", hideFromNonMembers: true });
  expect((await call(admin, "DELETE", `/space-groups/${a.id}`)).status).toBe(409);
  expect((await call(admin, "DELETE", `/space-groups/${b.id}`)).status).toBe(200);
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());
