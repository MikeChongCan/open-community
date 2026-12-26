import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { addToAccessGroup, issueApiKey, removeFromAccessGroup } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
let s: Awaited<ReturnType<typeof seed>>;
let app: ReturnType<typeof createApp>;

const call = (method: string, path: string, key: string, body?: unknown) =>
  app.fetch(
    new Request(`http://test/api/v1${path}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
const json = async (res: Response | Promise<Response>) => {
  const r = await res;
  const body = (await r.json()) as any;
  if (!r.ok) throw new Error(`${r.status}: ${JSON.stringify(body)}`);
  return body;
};
const mk = (slug: string, visibility: "open" | "private", groupId: string | null = null) =>
  db
    .insert(schema.spaces)
    .values({ communityId: s.communityId, groupId, type: "posts", slug, name: slug, visibility })
    .returning()
    .then((r) => r[0]!);

beforeAll(async () => {
  s = await seed(db, `ag-${Date.now()}`);
  app = createApp(db, []);
});

test("only admins, or agents with explicit scopes, manage access groups", async () => {
  expect((await call("GET", "/access-groups", s.keys.member)).status).toBe(403);
  expect((await call("POST", "/access-groups", s.keys.member, { name: "Nope" })).status).toBe(403);
  // A catch-all agent key is not enough.
  const wildcard = await issueApiKey(db, { actorId: s.actors.agent.id, name: "all", scopes: { actions: ["*"] } });
  expect((await call("GET", "/access-groups", wildcard)).status).toBe(403);
  const reader = await issueApiKey(db, { actorId: s.actors.agent.id, name: "reader", scopes: { actions: ["accessGroups.read"] } });
  expect((await call("GET", "/access-groups", reader)).status).toBe(200);
  expect((await call("POST", "/access-groups", reader, { name: "Nope" })).status).toBe(403);
  const writer = await issueApiKey(db, { actorId: s.actors.agent.id, name: "writer", scopes: { actions: ["accessGroups.*"] } });
  const created = await json(call("POST", "/access-groups", writer, { name: "Agent made" }));
  const [row] = await db.select().from(schema.auditLog).where(eq(schema.auditLog.subjectId, created.id));
  expect(row).toMatchObject({ action: "accessGroups.create", actorId: s.actors.agent.id });
  expect((await call("POST", "/access-groups", s.keys.admin, { name: "Agent made" })).status).toBe(409);
});

test("admins create groups with static spaces and dynamic space groups; members follow the group rules", async () => {
  const admin = s.keys.admin;
  const [paid] = await db.insert(schema.spaceGroups).values({ communityId: s.communityId, name: "Paid" }).returning();
  const lounge = await mk(`lounge-${Date.now()}`, "private", paid!.id);
  const vault = await mk(`vault-${Date.now()}`, "private");
  const commons = await mk(`commons-${Date.now()}`, "open");

  const group = await json(call("POST", "/access-groups", admin, { name: "Pro", spaceIds: [vault.id, commons.id], spaceGroupIds: [paid!.id] }));
  expect(group).toMatchObject({ name: "Pro", spaceIds: expect.arrayContaining([vault.id, commons.id]), spaceGroupIds: [paid!.id], memberCount: 0 });
  // Spaces from another community are refused.
  const other = await seed(db, `ag-other-${Date.now()}`);
  expect((await call("PUT", `/access-groups/${group.id}/spaces`, admin, { spaceIds: [other.spaces.general.id], spaceGroupIds: [] })).status).toBe(404);

  const added = await json(call("POST", `/access-groups/${group.id}/members`, admin, { handles: ["@mia"] }));
  expect(added.memberCount).toBe(1);
  const members = await json(call("GET", `/access-groups/${group.id}/members`, admin));
  expect(members.items.map((m: any) => m.actor.handle)).toEqual(["mia"]);
  const mia = s.keys.member;
  const notes = await json(call("GET", "/notifications", mia));
  expect(notes.items[0]).toMatchObject({ type: "access.granted", data: { name: "Pro" } });

  // Both the listed spaces and the spaces of the dynamic space group reach the member.
  const sidebar = await json(call("GET", "/spaces", mia));
  expect(sidebar.spaces.filter((x: any) => x.isMember).map((x: any) => x.id)).toEqual(expect.arrayContaining([lounge.id, vault.id, commons.id]));

  // Spaces held through an access group cannot be left; manual ones can.
  expect((await call("POST", `/spaces/${vault.id}/leave`, mia)).status).toBe(403);
  expect((await call("POST", `/spaces/${s.spaces.intros.id}/leave`, mia)).status).toBe(200);

  const mine = await json(call("GET", "/me/access", mia));
  const bySpace = new Map(mine.spaces.map((x: any) => [x.space.id, x]));
  expect(bySpace.get(vault.id)).toMatchObject({ source: "access_group", canLeave: false, accessGroups: [{ name: "Pro" }] });
  expect(bySpace.get(s.spaces.general.id)).toMatchObject({ source: "manual", canLeave: true, accessGroups: [] });
  expect(mine.accessGroups).toMatchObject([{ name: "Pro", source: "manual" }]);

  // Narrowing the group drops vault for members; removing the member drops the rest except what they rejoin.
  await json(call("PUT", `/access-groups/${group.id}/spaces`, admin, { spaceIds: [commons.id], spaceGroupIds: [paid!.id] }));
  expect((await json(call("GET", "/me/access", mia))).spaces.some((x: any) => x.space.id === vault.id)).toBe(false);
  const removed = await json(call("DELETE", `/access-groups/${group.id}/members/${s.actors.member.id}`, admin));
  expect(removed.removedSpaceIds.sort()).toEqual([lounge.id, commons.id].sort());
  expect((await call("DELETE", `/access-groups/${group.id}/members/${s.actors.member.id}`, admin)).status).toBe(404);

  // Rejoining the open space by hand makes it manual, so it survives the next removal.
  expect((await call("POST", `/spaces/${commons.id}/join`, mia)).status).toBe(200);
  await json(call("POST", `/access-groups/${group.id}/members`, admin, { actorIds: [s.actors.member.id] }));
  const again = new Map((await json(call("GET", "/me/access", mia))).spaces.map((x: any) => [x.space.id, x]));
  expect(again.get(commons.id)).toMatchObject({ source: "manual", accessGroups: [{ name: "Pro" }], canLeave: false });
  await json(call("DELETE", `/access-groups/${group.id}`, admin));
  const after = await json(call("GET", "/me/access", mia));
  expect(after.spaces.find((x: any) => x.space.id === commons.id)?.source).toBe("manual");
  expect(after.spaces.some((x: any) => x.space.id === lounge.id)).toBe(false);
  expect(after.accessGroups).toEqual([]);
  expect((await call("POST", `/spaces/${commons.id}/leave`, mia)).status).toBe(200);

  // History: gained and lost access, newest first, with the group and who did it.
  const history = (await json(call("GET", "/me/access", mia))).history;
  expect(history.map((h: any) => h.action)).toEqual([
    "spaces.leave",
    "accessGroups.delete",
    "accessGroups.addMember",
    "spaces.join",
    "accessGroups.removeMember",
    "accessGroups.setSpaces",
    "spaces.leave",
    "accessGroups.addMember",
  ]);
  expect(history[1]).toMatchObject({ accessGroup: { name: "Pro" }, by: { handle: "admin" }, lost: [{ id: lounge.id }] });
  expect(history.at(-1).gained.map((x: any) => x.id).sort()).toEqual([lounge.id, vault.id, commons.id].sort());

  // Only admins look at someone else's access.
  expect((await call("GET", `/members/${s.actors.admin.id}/access`, mia)).status).toBe(403);
  const seen = await json(call("GET", `/members/${s.actors.member.id}/access`, admin));
  expect(seen.actor.handle).toBe("mia");
  expect((await call("GET", `/members/${other.actors.member.id}/access`, admin)).status).toBe(404);
});

test("agents get read access through access groups, never write access", async () => {
  const room = await mk(`agents-room-${Date.now()}`, "private");
  const group = await json(call("POST", "/access-groups", s.keys.admin, { name: `Bots ${Date.now()}`, spaceIds: [room.id] }));
  await json(call("POST", `/access-groups/${group.id}/members`, s.keys.admin, { actorIds: [s.actors.agent.id] }));
  const key = await issueApiKey(db, { actorId: s.actors.agent.id, name: "poster", scopes: { actions: ["posts.*", "spaces.read"] } });
  expect((await call("GET", `/spaces/${room.id}/posts`, key)).status).toBe(200);
  const body = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }] };
  expect((await call("POST", `/spaces/${room.id}/posts`, key, { body })).status).toBe(403);
  // A human in the same group can post.
  await json(call("POST", `/access-groups/${group.id}/members`, s.keys.admin, { handles: ["mia"] }));
  expect((await call("POST", `/spaces/${room.id}/posts`, s.keys.member, { body })).status).toBe(200);
  const [membership] = await db
    .select()
    .from(schema.spaceMembers)
    .where(and(eq(schema.spaceMembers.spaceId, room.id), eq(schema.spaceMembers.actorId, s.actors.agent.id)));
  expect(membership?.source).toBe("access_group");
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());

test("one membership row per group: a stronger grant source replaces a weaker one, never the reverse", async () => {
  const group = await json(call("POST", "/access-groups", s.keys.admin, { name: `Precedence ${Date.now()}` }));
  const actorId = s.actors.member.id;
  const source = async () =>
    (await db.select().from(schema.accessGroupMembers).where(and(eq(schema.accessGroupMembers.accessGroupId, group.id), eq(schema.accessGroupMembers.actorId, actorId))))[0]?.source;
  // Joined a free group, then bought it: purchase; then an admin adds them: manual.
  await addToAccessGroup(db, { accessGroupId: group.id, actorId, source: "self" });
  expect(await source()).toBe("self");
  await addToAccessGroup(db, { accessGroupId: group.id, actorId, source: "purchase" });
  expect(await source()).toBe("purchase");
  await addToAccessGroup(db, { accessGroupId: group.id, actorId });
  expect(await source()).toBe("manual");
  // A later purchase or free join does not weaken it, so its end can never take a given group away.
  await addToAccessGroup(db, { accessGroupId: group.id, actorId, source: "purchase" });
  await addToAccessGroup(db, { accessGroupId: group.id, actorId, source: "self" });
  expect(await source()).toBe("manual");
  expect((await removeFromAccessGroup(db, { accessGroupId: group.id, actorId, source: "purchase" })).removedSpaceIds).toEqual([]);
  expect(await source()).toBe("manual");
});
