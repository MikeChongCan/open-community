import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { issueApiKey, upcomingEventsForDigest } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** Event lists say what the viewer may do with each event: the same answer the RSVP call gives. */

setDefaultTimeout(60_000);

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
let queries = 0;
const counted = drizzle(db.$client, { schema, casing: "snake_case", logger: { logQuery: () => void queries++ } });
const app = createApp(counted, [], { webUrl: "https://example.test", secret: "test-calendar-secret" });
let s: Awaited<ReturnType<typeof seed>>;
let n = 0;
const HOUR = 3_600_000;
const inHours = (h: number) => new Date(Date.now() + h * HOUR).toISOString();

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

async function member(name: string, opts: { actions?: string[]; level?: number; join?: string[] } = {}) {
  const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `${name.toLowerCase()}${n++}`, displayName: name, role: "member" }).returning();
  if (opts.level) await db.insert(schema.memberPoints).values({ actorId: actor!.id, communityId: s.communityId, points: 100, level: opts.level });
  const key = await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: opts.actions ?? ["*"] } });
  for (const spaceId of opts.join ?? []) expect((await call(key, "POST", `/spaces/${spaceId}/join`)).status).toBe(200);
  return { id: actor!.id, key };
}

async function eventSpace() {
  const r = await call(s.keys.admin, "POST", "/spaces", { type: "events", name: `Gate ${n++}`, visibility: "open" });
  expect(r.status).toBe(200);
  return r.json.id as string;
}

async function createEvent(spaceId: string, extra: Record<string, unknown> = {}) {
  const r = await call(s.keys.admin, "POST", "/events", {
    spaceId,
    title: `Event ${n++}`,
    body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }] },
    startsAt: inHours(48),
    endsAt: inHours(49),
    timezone: "Asia/Shanghai",
    location: { type: "in_person", address: "Here" },
    ...extra,
  });
  expect(r.status).toBe(200);
  return r.json.id as string;
}

const listed = async (key: string, spaceId: string, filter = "all") => {
  const r = await call(key, "GET", `/events?spaceId=${spaceId}&filter=${filter}&limit=200`);
  expect(r.status).toBe(200);
  return r.json.items as any[];
};

beforeAll(async () => {
  s = await seed(db, `event-gate-${Date.now()}`);
});
afterAll(() => db.$client.end());

test("for every state, the list says what the RSVP call then does", async () => {
  const spaceId = await eventSpace();
  const [group] = await db.insert(schema.accessGroups).values({ communityId: s.communityId, name: `Course buyers ${n++}` }).returning();
  const events = {
    open: await createEvent(spaceId),
    full: await createEvent(spaceId, { capacity: 1 }),
    level: await createEvent(spaceId, { rsvpRestriction: { accessGroupIds: [], minLevel: 3 } }),
    group: await createEvent(spaceId, { rsvpRestriction: { accessGroupIds: [group!.id], minLevel: null } }),
    either: await createEvent(spaceId, { rsvpRestriction: { accessGroupIds: [group!.id], minLevel: 3 } }),
    ended: await createEvent(spaceId, { startsAt: inHours(-3), endsAt: inHours(-2) }),
    started: await createEvent(spaceId, { startsAt: inHours(-1), endsAt: inHours(1) }),
  };
  expect((await call(s.keys.admin, "POST", `/events/${events.full}/rsvp`, { status: "going" })).json.status).toBe("going");

  const low = await member("Low", { join: [spaceId] });
  const high = await member("High", { level: 3, join: [spaceId] });
  const buyer = await member("Buyer", { join: [spaceId] });
  await db.insert(schema.accessGroupMembers).values({ accessGroupId: group!.id, actorId: buyer.id });
  const outsider = await member("Outsider");
  const guest = await member("Guest");
  const host = await member("Host");
  for (const id of Object.values(events)) await db.insert(schema.eventHosts).values({ eventId: id, actorId: host.id }).onConflictDoNothing();
  for (const id of [events.open, events.level, events.group]) await db.insert(schema.eventInvitations).values({ eventId: id, actorId: guest.id, source: "manual" });
  const reader = await member("Reader", { actions: ["events.read", "posts.read", "spaces.*"], join: [spaceId] });

  type Name = keyof typeof events;
  const all = <T>(value: T) => Object.fromEntries(Object.keys(events).map((k) => [k, value])) as Record<Name, T>;
  const open = { ...all<string | null>(null), ended: "ended" };
  const expected: [string, string, Record<Name, string | null>][] = [
    ["low level member", low.key, { ...open, level: "restricted", group: "restricted", either: "restricted" }],
    ["level 3 member", high.key, { ...open, group: "restricted" }],
    ["access group member", buyer.key, { ...open, level: "restricted" }],
    ["not in the space", outsider.key, { ...all("join_space"), ended: "ended" }],
    ["invited, not in the space", guest.key, { ...all<string | null>("join_space"), open: null, level: null, group: null, ended: "ended" }],
    ["host", host.key, open],
    ["admin", s.keys.admin, open],
    ["key that may not RSVP", reader.key, all("not_allowed")],
  ];
  for (const [who, key, gates] of expected) {
    const items = await listed(key, spaceId);
    for (const [name, id] of Object.entries(events)) {
      const gate = items.find((e) => e.id === id).viewer.rsvpGate;
      expect([who, name, gate?.code ?? null]).toEqual([who, name, gates[name as Name]]);
      // The event page reads the same answer.
      expect((await call(key, "GET", `/events/${id}`)).json.rsvpGate).toEqual(gate);
      const r = await call(key, "POST", `/events/${id}/rsvp`, { status: "going" });
      if (!gate) {
        expect([who, name, r.status]).toEqual([who, name, 200]);
      } else {
        expect([who, name, r.status]).toEqual([who, name, gate.code === "ended" ? 400 : 403]);
        expect(r.json.message).toBe(gate.reason);
      }
    }
  }
  // Full: nothing forbids answering, and the call puts the member in line, as `full` on the row says.
  const late = await member("Late", { join: [spaceId] });
  const row = (await listed(late.key, spaceId)).find((e) => e.id === events.full);
  expect([row.full, row.viewer.rsvpGate]).toEqual([true, null]);
  expect((await call(late.key, "POST", `/events/${events.full}/rsvp`, { status: "going" })).json.status).toBe("waitlist");
});

test("whoever holds a place can always give it up, until the event ends", async () => {
  const spaceId = await eventSpace();
  const [group] = await db.insert(schema.accessGroups).values({ communityId: s.communityId, name: `Alumni ${n++}` }).returning();
  const event = await createEvent(spaceId, { capacity: 1, rsvpRestriction: { accessGroupIds: [group!.id], minLevel: 3 } });
  const holder = await member("Holder", { level: 3, join: [spaceId] });
  const waiting = await member("Waiting", { join: [spaceId] });
  await db.insert(schema.accessGroupMembers).values({ accessGroupId: group!.id, actorId: waiting.id });
  const rsvp = async (key: string, status: "going" | "not_going") => call(key, "POST", `/events/${event}/rsvp`, { status });
  const seen = async (key: string) => (await listed(key, spaceId)).find((e) => e.id === event).viewer;
  expect((await rsvp(holder.key, "going")).json.status).toBe("going");
  expect((await rsvp(waiting.key, "going")).json.status).toBe("waitlist");

  // Both lose what let them in: the level, the group, and then the membership.
  await db.delete(schema.memberPoints).where(eq(schema.memberPoints.actorId, holder.id));
  await db.delete(schema.accessGroupMembers).where(eq(schema.accessGroupMembers.actorId, waiting.id));
  expect([await seen(holder.key), await seen(waiting.key)].map((v) => [v.rsvp, v.rsvpGate])).toEqual([
    ["going", null],
    ["waitlist", null],
  ]);
  expect((await call(holder.key, "POST", `/spaces/${spaceId}/leave`)).status).toBe(200);
  expect((await seen(holder.key)).rsvpGate).toBeNull();
  expect((await call(holder.key, "GET", `/events/${event}`)).json.rsvpGate).toBeNull();
  // Asking again for the place already held changes nothing.
  expect((await rsvp(holder.key, "going")).json.status).toBe("going");

  expect((await rsvp(holder.key, "not_going")).json.status).toBe("not_going");
  // The freed seat goes to the line, and the one who gave it up is refused a new one.
  expect((await seen(waiting.key)).rsvp).toBe("going");
  expect((await seen(holder.key)).rsvpGate.code).toBe("join_space");
  expect((await rsvp(holder.key, "going")).status).toBe(403);
  expect((await rsvp(waiting.key, "not_going")).json.status).toBe("not_going");
  expect((await seen(waiting.key)).rsvpGate.code).toBe("restricted");

  // Once it has ended there is nothing left to give up.
  expect((await rsvp(s.keys.admin, "going")).status).toBe(200);
  await db.update(schema.events).set({ startsAt: new Date(Date.now() - 2 * HOUR), endsAt: new Date(Date.now() - HOUR) }).where(eq(schema.events.postId, event));
  expect((await seen(s.keys.admin)).rsvpGate.code).toBe("ended");
  expect((await rsvp(s.keys.admin, "not_going")).status).toBe(400);
});

test("the list answers for 100 events in as many queries as for one", async () => {
  const [group] = await db.insert(schema.accessGroups).values({ communityId: s.communityId, name: `Paid ${n++}` }).returning();
  const restriction = { accessGroupIds: [group!.id], minLevel: 3 };
  const [one, many] = [await eventSpace(), await eventSpace()];
  await createEvent(one, { rsvpRestriction: restriction, recurrence: { freq: "daily", interval: 1, count: 1 } });
  await createEvent(many, { rsvpRestriction: restriction, recurrence: { freq: "daily", interval: 1, count: 100 } });
  const viewer = await member("Counter", { join: [one, many] });
  const measure = async (spaceId: string) => {
    await listed(viewer.key, spaceId);
    queries = 0;
    const started = performance.now();
    const items = await listed(viewer.key, spaceId);
    const ms = Math.round(performance.now() - started);
    expect(items.every((e) => e.viewer.rsvpGate.code === "restricted")).toBe(true);
    return { events: items.length, queries, ms };
  };
  const [a, b] = [await measure(one), await measure(many)];
  console.log("event list", a, b);
  expect([a.events, b.events]).toEqual([1, 100]);
  expect(b.queries).toBe(a.queries);
  await db.delete(schema.accessGroups).where(eq(schema.accessGroups.id, group!.id));
});

test("a block takes its author's events out of every list and notice, except the places already held", async () => {
  const spaceId = await eventSpace();
  const WORD = `zqblock${Date.now()}`;
  const author = await member("Organiser", { join: [spaceId] });
  await db.insert(schema.spaceMembers).values({ spaceId, actorId: author.id, role: "moderator" }).onConflictDoUpdate({ target: [schema.spaceMembers.spaceId, schema.spaceMembers.actorId], set: { role: "moderator" } });
  const holder = await member("Keeper", { join: [spaceId] });
  const waiting = await member("Queued", { join: [spaceId] });
  const passerby = await member("Passerby", { join: [spaceId] });
  // A co-host is bound by their own block like anyone else.
  const cohost = await member("Cohost", { join: [spaceId] });
  const by = async (key: string, title: string, extra: Record<string, unknown> = {}) => {
    const r = await call(key, "POST", "/events", {
      spaceId,
      title: `${WORD} ${title}`,
      body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Their words" }] }] },
      startsAt: inHours(48),
      endsAt: inHours(49),
      timezone: "UTC",
      location: { type: "online", url: "https://meet.example.test/room" },
      ...extra,
    });
    expect(r.status).toBe(200);
    return r.json.id as string;
  };
  const held = await by(author.key, "held", { capacity: 1, hostIds: [author.id, cohost.id] });
  const other = await by(author.key, "other");
  // The author is hidden from members: nothing about it may change with a block, or the block would name them.
  const unsigned = await by(author.key, "unsigned");
  expect((await call(s.keys.admin, "PATCH", `/posts/${unsigned}/moderation`, { authorHidden: true })).status).toBe(200);
  const rsvp = (key: string, id: string, status: "going" | "not_going") => call(key, "POST", `/events/${id}/rsvp`, { status });
  expect((await rsvp(holder.key, held, "going")).json.status).toBe("going");
  expect((await rsvp(waiting.key, held, "going")).json.status).toBe("waitlist");
  for (const who of [holder, passerby]) expect((await call(who.key, "PUT", `/me/bookmarks/post/${other}`)).status).toBe(200);
  for (const who of [holder, waiting, passerby, cohost]) expect((await call(who.key, "POST", "/chat/blocks", { actorId: author.id })).status).toBe(200);

  const ids = (items: { id: string }[]) => items.map((e) => e.id).sort();
  const search = async (key: string) => (await call(key, "GET", `/search?q=${WORD}&type=events&limit=20`)).json.groups.flatMap((g: any) => g.items).map((h: any) => h.id);
  const feed = async (key: string, query = "") => {
    const { personal } = (await call(key, "GET", "/events/calendar-feeds")).json;
    const res = await app.fetch(new Request(`http://test${personal}${query}`));
    expect(res.status).toBe(200);
    return (await res.text()).replaceAll("\r\n ", "");
  };
  for (const who of [holder, waiting, passerby, cohost]) {
    const holds = who === holder || who === waiting;
    for (const filter of ["upcoming", "all", "hosting"]) expect(ids(await listed(who.key, spaceId, filter))).toEqual(filter === "hosting" ? [] : [unsigned]);
    expect(await search(who.key)).toEqual([unsigned]);
    expect(ids(await listed(who.key, spaceId, "going"))).toEqual(holds ? [held] : []);
    expect((await call(who.key, "GET", `/events/${held}`)).status).toBe(404);
    const calendar = await feed(who.key);
    expect([calendar.includes(`${WORD} held`), calendar.includes(`${WORD} other`), calendar.includes("Their words"), calendar.includes("meet.example.test")]).toEqual([holds, false, false, false]);
    expect(await feed(who.key, `?space=${spaceId}`)).not.toContain(`${WORD} held`);
    expect((await call(who.key, "GET", "/me/bookmarks?type=all&limit=50")).json.items.map((i: any) => i.subjectId)).not.toContain(other);
  }

  // Nor does the weekly digest name them.
  expect((await upcomingEventsForDigest(db, passerby.id, [spaceId], new Date())).map((e) => e.id)).toEqual([unsigned]);

  // The row says which place is held, and nothing else of what its author wrote.
  const [row] = await listed(holder.key, spaceId, "going");
  expect(row).toMatchObject({ title: `${WORD} held`, excerpt: "", coverUrl: null, hosts: [], location: { type: "online", url: null }, viewer: { rsvp: "going", rsvpGate: null, authorBlocked: true, canManage: false } });

  // Notices: the ones about a held place stay, unquoted; the rest are neither shown nor made.
  const notices = async (key: string) => (await call(key, "GET", "/notifications?limit=50")).json.items.filter((i: any) => i.subjectType === "event");
  expect((await notices(holder.key)).map((i: any) => [i.type, i.subjectId, i.preview.excerpt])).toEqual([["event.confirmed", held, null]]);
  expect(await notices(passerby.key)).toEqual([]);
  expect((await call(author.key, "POST", `/events/${other}/invitations`, { actorIds: [passerby.id] })).status).toBe(200);
  expect(await db.select().from(schema.notifications).where(and(eq(schema.notifications.recipientId, passerby.id), eq(schema.notifications.subjectId, other), eq(schema.notifications.subjectType, "event")))).toEqual([]);

  // Someone without a place gets nowhere; the holders can leave, and a retry of that is answered.
  expect((await rsvp(passerby.key, held, "going")).status).toBe(404);
  expect((await rsvp(passerby.key, held, "not_going")).status).toBe(404);
  expect((await rsvp(holder.key, held, "going")).json).toEqual({ status: "going", event: null });
  expect((await rsvp(holder.key, held, "not_going")).json).toEqual({ status: "not_going", event: null });
  expect((await rsvp(holder.key, held, "not_going")).json).toEqual({ status: "not_going", event: null });
  expect((await rsvp(holder.key, held, "going")).status).toBe(404);
  expect(ids(await listed(holder.key, spaceId, "going"))).toEqual([]);
  // The seat went to the one waiting, who hears of it and can give it up too.
  expect((await listed(waiting.key, spaceId, "going"))[0].viewer.rsvp).toBe("going");
  expect((await notices(waiting.key)).map((i: any) => i.type)).toContain("event.promoted");
  expect((await rsvp(waiting.key, held, "not_going")).json.status).toBe("not_going");
});

test("auto mode signs nobody up for an event their block closes to them", async () => {
  const spaceId = await eventSpace();
  expect((await call(s.keys.admin, "PATCH", `/spaces/${spaceId}`, { eventSettings: { rsvpMode: "auto" } })).status).toBe(200);
  const blocker = await member("Blocker", { join: [spaceId] });
  const plain = await member("Plain", { join: [spaceId] });
  const [author] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `auto${Date.now()}`, displayName: "Auto author", role: "member" }).returning();
  await db.insert(schema.spaceMembers).values({ spaceId, actorId: author!.id, role: "moderator" });
  const key = await issueApiKey(db, { actorId: author!.id, name: "test", scopes: { actions: ["*"] } });
  expect((await call(blocker.key, "POST", "/chat/blocks", { actorId: author!.id })).status).toBe(200);
  const r = await call(key, "POST", "/events", { spaceId, title: "Auto", body: { type: "doc", content: [] }, startsAt: inHours(48), endsAt: inHours(49), timezone: "UTC", location: { type: "tbd" } });
  expect(r.status).toBe(200);
  const rsvps = await db.select({ actorId: schema.eventRsvps.actorId }).from(schema.eventRsvps).where(eq(schema.eventRsvps.eventId, r.json.id));
  expect([rsvps.some((v) => v.actorId === plain.id), rsvps.some((v) => v.actorId === blocker.id)]).toEqual([true, false]);
});
