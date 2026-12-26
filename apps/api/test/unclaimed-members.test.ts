import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { ensureMember, issueApiKey } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** Imported members who have not signed in: listed (when the source allowed it), marked, never messageable or mentionable. */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db);
let s: Awaited<ReturnType<typeof seed>>;
let importer: string;
const ids: Record<string, string> = {};

async function call(key: string, method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://test/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

beforeAll(async () => {
  s = await seed(db, `unclaimed-${Date.now()}`);
  importer = await issueApiKey(db, { actorId: s.actors.admin.id, name: "importer", scopes: { actions: ["import.write"] } });
  const add = async (name: string, extra: object) => {
    const res = await call(importer, "POST", "/import/members", { name, source: "csv", email: `${name.toLowerCase()}@import.test`, ...extra });
    expect(res.status).toBe(200);
    ids[name] = res.json.id;
  };
  await add("Visible", { showInDirectory: true, allowDms: false });
  await add("Hidden", { showInDirectory: false });
  await add("Unknown", {});
  await add("Gone", { showInDirectory: true, status: "deactivated" });
});

afterAll(async () => {
  await db.$client.end();
});

const names = (r: { json: any }) => r.json.items.map((m: any) => m.actor.displayName);

test("the directory lists unclaimed members only when the source's setting allowed it, marked and without presence", async () => {
  const res = await call(s.keys.member, "GET", "/directory?limit=50");
  const list = names(res);
  expect(list).toContain("Visible");
  for (const hidden of ["Hidden", "Unknown", "Gone"]) expect(list).not.toContain(hidden);
  const visible = res.json.items.find((m: any) => m.actor.displayName === "Visible");
  expect(visible.actor.unclaimed).toBe(true);
  expect(visible.online).toMatchObject({ status: "offline", lastSeenAt: null });
  expect(res.json.items.find((m: any) => m.actor.id === s.actors.member.id).actor.unclaimed).toBeUndefined();
  // Unknown visibility is stored as hidden, and the source's DM setting is kept for when they claim.
  const [row] = await db.select().from(schema.actors).where(eq(schema.actors.id, ids.Unknown!));
  expect(row).toMatchObject({ importedFrom: "csv", showInDirectory: false });
  expect((await db.select().from(schema.actors).where(eq(schema.actors.id, ids.Visible!)))[0]!.allowDms).toBe(false);
  // Invited people who have not signed in are still not listed.
  await call(s.keys.admin, "POST", "/invites/email", { invitees: [{ email: "pending@import.test", name: "Pending" }] });
  expect(names(await call(s.keys.member, "GET", "/directory?limit=50"))).not.toContain("Pending");
});

test("member search follows directory visibility; @mention suggestions leave unclaimed members out", async () => {
  const found = await call(s.keys.member, "GET", "/search?q=Visible&type=members");
  expect(JSON.stringify(found.json)).toContain("Visible");
  expect(JSON.stringify((await call(s.keys.member, "GET", "/search?q=Hidden&type=members")).json)).not.toContain(ids.Hidden!);
  expect(names(await call(s.keys.member, "GET", "/directory?q=Visible&claimedOnly=true"))).toEqual([]);
  expect(names(await call(s.keys.member, "GET", "/directory?q=Visible"))).toEqual(["Visible"]);
});

test("the profile opens for members with the unclaimed mark and a DM hint; no DM or group DM can be started", async () => {
  const p = await call(s.keys.member, "GET", `/members/${ids.Visible}/profile`);
  expect(p.status).toBe(200);
  expect(p.json.actor.unclaimed).toBe(true);
  expect(p.json.messageRestriction).toBe("recipient_unclaimed");
  expect(p.json.showInDirectory).toBeNull();
  for (const key of [s.keys.member, s.keys.admin]) {
    const dm = await call(key, "POST", "/conversations/dm", { actorId: ids.Visible });
    expect(dm.status).toBe(403);
    expect(dm.json.data?.reason ?? JSON.stringify(dm.json)).toContain("DM_RECIPIENT_UNCLAIMED");
  }
  const group = await call(s.keys.admin, "POST", "/conversations/group", { actorIds: [ids.Visible, s.actors.member.id] });
  expect(group.status).toBe(403);
  // They are not offered when picking someone to message.
  expect(JSON.stringify((await call(s.keys.member, "GET", "/chat/people?q=Visible")).json)).not.toContain(ids.Visible!);
});

test("the leaderboard ranks only real Terminus points, never unclaimed members", async () => {
  const board = await call(s.keys.member, "GET", "/leaderboard?window=all&limit=100");
  expect(JSON.stringify(board.json)).not.toContain(ids.Visible!);
});

test("claiming lists a member hidden only for unknown visibility; an explicit 'hidden' stays", async () => {
  const claim = async (name: string) => {
    const userId = Bun.randomUUIDv7();
    const email = `${name.toLowerCase()}-${Date.now()}@import.test`;
    // A verified email (a sign-in link or code): accounts made by a payment, unverified, never claim.
    await db.insert(schema.users).values({ id: userId, name, email, emailVerified: true });
    const res = await call(importer, "POST", "/import/members", { name, email, ...(name === "Shy" ? { showInDirectory: false } : {}) });
    const [community] = await db.select().from(schema.communities).where(eq(schema.communities.id, s.communityId));
    const actor = await ensureMember(db, { id: userId, name, email, image: null }, community!);
    expect(actor.id).toBe(res.json.id);
    return actor;
  };
  expect(await claim("Curious")).toMatchObject({ showInDirectory: true, directoryVisibilityUnknown: false });
  expect(await claim("Shy")).toMatchObject({ showInDirectory: false, directoryVisibilityUnknown: false });
  const list = names(await call(s.keys.member, "GET", "/directory?limit=100"));
  expect(list).toContain("Curious");
  expect(list).not.toContain("Shy");
});

test("admins bulk-reveal imported members of unknown visibility; agents and members cannot; the source's explicit 'hidden' stays", async () => {
  const agentKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "agent", scopes: { actions: ["*", "members.write", "members.*"] } });
  for (const key of [s.keys.member, agentKey]) {
    expect((await call(key, "POST", "/members/imported/reveal", {})).status).toBe(403);
    expect((await call(key, "GET", "/members/imported/hidden")).status).toBe(403);
  }
  expect((await call(s.keys.admin, "GET", "/members/imported/hidden")).json.count).toBe(1); // Unknown
  const res = await call(s.keys.admin, "POST", "/members/imported/reveal", {});
  expect(res.json).toEqual({ revealed: 1 });
  expect((await call(s.keys.admin, "GET", "/members/imported/hidden")).json.count).toBe(0);
  const directory = await call(s.keys.member, "GET", "/directory?limit=100");
  const unknown = directory.json.items.find((m: any) => m.actor.id === ids.Unknown);
  expect(unknown.actor.unclaimed).toBe(true);
  for (const hidden of ["Hidden", "Gone"]) expect(names(directory)).not.toContain(hidden);
  // Still out of the leaderboard and @mention suggestions, still no DMs.
  expect(names(await call(s.keys.member, "GET", "/directory?q=Unknown&claimedOnly=true"))).toEqual([]);
  expect((await call(s.keys.member, "POST", "/conversations/dm", { actorId: ids.Unknown })).status).toBe(403);
  const [log] = await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "members.reveal_imported"), eq(schema.auditLog.subjectId, s.communityId)));
  expect(log).toMatchObject({ actorId: s.actors.admin.id });
  expect((log!.payload as any).count).toBe(1);
});
