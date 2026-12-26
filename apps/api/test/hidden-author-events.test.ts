import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { eq } from "drizzle-orm";
import { drainOutboxUntilEmpty, eventEventHandlers, issueApiKey, mergeEventHandlers, notificationEventHandlers, sendEventReminders, type EmailMessage, type EventHandlers, type PushMessage } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/**
 * An event is a post, and its author is by default its host. Once an admin hides the author, the hosts must not name
 * them either: not on the event, its public page, its calendar entries, its reminders or anything it sends.
 */

setDefaultTimeout(60_000);

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db, [], { webUrl: "https://app.test", secret: "hidden-hosts" });
let s: Awaited<ReturnType<typeof seed>>;
let n = 0;

const NAME = "Quillwort Zimmerfeld";
const WORD = `marmalade${Date.now()}`;
type Person = { id: string; key: string; email: string };
let author: Person, cohost: Person, member: Person, spaceModerator: Person, agentKey: string;
let spaceId: string;

async function raw(key: string | null, method: string, path: string, body?: unknown) {
  return app.fetch(
    new Request(path.startsWith("/api/") || path === "/mcp" ? `http://test${path}` : `http://test/api/v1${path}`, {
      method,
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}
async function ok(key: string | null, method: string, path: string, body?: unknown) {
  const res = await raw(key, method, path, body);
  if (res.status !== 200) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as any;
}
const mcp = async (key: string, name: string, args: unknown) => (await raw(key, "POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).text();

const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
/** On the minute, like the apps send it. */
const inHours = (h: number) => new Date(Math.floor((Date.now() + h * 3_600_000) / 60_000) * 60_000).toISOString();

async function person(displayName: string, spaceRole: "member" | "moderator" = "member", kind: "human" | "agent" = "human"): Promise<Person> {
  const handle = `hev${Date.now()}${n++}`;
  const email = `${handle}@example.test`;
  const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind, handle, displayName, email }).returning();
  await db.insert(schema.spaceMembers).values({ spaceId, actorId: actor!.id, role: spaceRole });
  if (kind === "agent") await db.insert(schema.agents).values({ actorId: actor!.id, ownerActorId: s.actors.admin.id });
  return { id: actor!.id, email, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

const createEvent = (who: Person, extra: Record<string, unknown> = {}) =>
  ok(who.key, "POST", "/events", { spaceId, title: `${WORD} ${n++}`, body: doc("come"), startsAt: inHours(48), endsAt: inHours(49), timezone: "UTC", location: { type: "online", url: "https://zoom.example/j/1" }, publicRsvp: true, ...extra });
const hideAuthor = (id: string) => ok(s.keys.admin, "PATCH", `/posts/${id}/moderation`, { authorHidden: true });
const hostIds = (e: any) => e.hosts.map((h: any) => h.id);

const namesNobody = (answer: unknown) => {
  const text = typeof answer === "string" ? answer : JSON.stringify(answer);
  expect(text).not.toContain(author.id);
  expect(text).not.toContain(NAME);
};

const emails: EmailMessage[] = [];
const pushes: PushMessage[] = [];
let handlers: EventHandlers;
const drain = () => drainOutboxUntilEmpty(db, handlers);

beforeAll(async () => {
  s = await seed(db, `hidden-hosts-${Date.now()}`);
  const deps = {
    webUrl: "https://app.test",
    sendEmail: (m: EmailMessage) => void emails.push(m),
    push: { send: async (messages: PushMessage[]) => (pushes.push(...messages), messages.map((m) => ({ token: m.to, ok: true }))) },
  };
  // The worker, for this community only (test files share one outbox).
  const all = mergeEventHandlers(notificationEventHandlers(deps), eventEventHandlers(deps));
  handlers = Object.fromEntries(Object.entries(all).map(([type, list]) => [type, list.map((h) => (e: any, d: any) => (e.communityId === s.communityId ? h(e, d) : undefined))]));
  await drain();
  spaceId = (await ok(s.keys.admin, "POST", "/spaces", { type: "events", name: `Hidden hosts ${n++}`, visibility: "open" })).id;
  author = await person(NAME);
  cohost = await person("Second Host");
  member = await person("Plain Member");
  spaceModerator = await person("Space Moderator", "moderator");
  await db.insert(schema.spaceMembers).values({ spaceId, actorId: s.actors.agent.id }).onConflictDoNothing();
  agentKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "wild", scopes: { actions: ["*", "events.*"] } });
}, 120_000);

afterAll(() => db.$client.end());

test("hosts leave the hidden author out for everyone but moderators and the author; other hosts stay", async () => {
  const alone = await createEvent(author);
  const shared = await createEvent(author, { hostIds: [author.id, cohost.id] });
  expect(hostIds(await ok(member.key, "GET", `/events/${alone.id}`))).toEqual([author.id]);
  await hideAuthor(alone.id);
  await hideAuthor(shared.id);

  const views: [string, (key: string, id: string) => Promise<any>][] = [
    ["event page", (key, id) => ok(key, "GET", `/events/${id}`)],
    ["event list", async (key, id) => (await ok(key, "GET", `/events?spaceId=${spaceId}&limit=50`)).items.find((e: any) => e.id === id)],
    ["RSVP answer", async (key, id) => (await ok(key, "POST", `/events/${id}/rsvp`, { status: "going" })).event],
  ];
  for (const [name, view] of views) {
    for (const key of [member.key, agentKey, cohost.key]) {
      expect([name, hostIds(await view(key, alone.id))]).toEqual([name, []]);
      const seen = await view(key, shared.id);
      expect([name, hostIds(seen)]).toEqual([name, [cohost.id]]);
      namesNobody([await view(key, alone.id), seen]);
    }
    for (const key of [s.keys.admin, spaceModerator.key, author.key]) {
      expect([name, hostIds(await view(key, alone.id))]).toEqual([name, [author.id]]);
      expect([name, hostIds(await view(key, shared.id)).sort()]).toEqual([name, [author.id, cohost.id].sort()]);
    }
  }
  // They still host it.
  expect((await ok(author.key, "GET", `/events/${alone.id}`)).viewer).toMatchObject({ host: true, canManage: true });
});

test("the public page, calendars, search, saved events and MCP tools name nobody", async () => {
  const alone = await createEvent(author);
  const shared = await createEvent(author, { hostIds: [author.id, cohost.id] });
  expect((await ok(null, "GET", `/api/public/events/${alone.id}`)).hosts).toEqual([NAME]);
  await hideAuthor(alone.id);
  await hideAuthor(shared.id);
  expect((await ok(null, "GET", `/api/public/events/${alone.id}`)).hosts).toEqual([]);
  expect((await ok(null, "GET", `/api/public/events/${shared.id}`)).hosts).toEqual(["Second Host"]);
  namesNobody(await (await app.fetch(new Request(`http://test/e/${alone.id}`))).text());

  await ok(member.key, "POST", `/events/${alone.id}/rsvp`, { status: "going" });
  await ok(member.key, "PUT", `/me/bookmarks/event/${alone.id}`);
  const event = await ok(member.key, "GET", `/events/${alone.id}`);
  for (const path of [event.calendarPath, (await ok(member.key, "GET", "/events/calendar-feeds")).personal]) {
    const ics = await (await raw(null, "GET", path)).text();
    expect(ics).toContain(WORD);
    namesNobody(ics);
  }
  namesNobody(await ok(member.key, "GET", `/search?q=${WORD}&type=events`));
  namesNobody(await ok(member.key, "GET", "/me/bookmarks?limit=50"));
  for (const [tool, args] of [["events_get", { eventId: alone.id }], ["events_list", { spaceId, limit: 50 }]] as const) {
    const answer = await mcp(agentKey, tool, args);
    expect([tool, answer.includes(alone.id), answer.includes('"isError":true')]).toEqual([tool, true, false]);
    if (tool === "events_get") namesNobody(answer);
  }
});

test("reminders: a co-host does not learn the sender, and nobody hears it from the notification, email or push", async () => {
  const event = await createEvent(author, { hostIds: [author.id, cohost.id], startsAt: inHours(23.9), endsAt: inHours(25) });
  await ok(member.key, "POST", `/events/${event.id}/rsvp`, { status: "going" });
  await ok(member.key, "POST", "/notifications/push-tokens", { token: `ExponentPushToken[hev-${member.id}]`, platform: "ios" });
  await hideAuthor(event.id);

  for (const reminders of [(await ok(cohost.key, "GET", `/events/${event.id}`)).reminders, (await ok(cohost.key, "GET", `/events/${event.id}/reminders`)).items, (await ok(agentKey, "GET", `/events/${event.id}/reminders`)).items]) {
    expect(reminders).toMatchObject([{ isDefault: true, sender: null }]);
    namesNobody(reminders);
  }
  expect((await ok(spaceModerator.key, "GET", `/events/${event.id}/reminders`)).items).toMatchObject([{ sender: { id: author.id } }]);
  // Naming them as a sender is refused like naming any member who does not host.
  const guess = (senderId: string) => raw(cohost.key, "POST", `/events/${event.id}/reminders`, { subject: "S", body: "B", offsetMinutes: 5, senderId });
  expect((await guess(member.id)).status).toBe(400);
  expect((await guess(author.id)).status).toBe(400);

  emails.length = 0;
  pushes.length = 0;
  await sendEventReminders(db, { webUrl: "https://app.test" });
  await drain();
  const items = (await ok(member.key, "GET", "/notifications?limit=50")).items.filter((i: any) => i.subjectId === event.id);
  expect(items.map((i: any) => i.type)).toContain("event.reminder");
  for (const item of items) expect(item.actor).toBeNull();
  namesNobody(items);
  const mail = emails.filter((m) => m.to === member.email);
  expect(mail.length).toBeGreaterThan(0);
  expect(pushes.length).toBeGreaterThan(0);
  namesNobody([mail, pushes]);
});

test("an agent whose authorship is hidden is not named by \"Sent by\" either", async () => {
  const bot = await person(NAME, "member", "agent");
  const event = await createEvent(bot, { startsAt: inHours(23.9), endsAt: inHours(25) });
  await ok(member.key, "POST", `/events/${event.id}/rsvp`, { status: "going" });
  const reminder = async (key: string) => (await ok(key, "GET", "/notifications?limit=50")).items.find((i: any) => i.subjectId === event.id && i.type === "event.reminder");
  await sendEventReminders(db);
  expect(await reminder(member.key)).toMatchObject({ actor: { id: bot.id }, data: { sentBy: NAME } });
  await hideAuthor(event.id);
  emails.length = 0;
  await drain();
  const seen = await reminder(member.key);
  expect(seen).toMatchObject({ actor: null });
  namesNobody(seen);
  const mail = emails.filter((m) => m.to === member.email);
  expect(mail.length).toBeGreaterThan(0);
  namesNobody(mail);
});

test("a co-host who edits the event keeps the host they cannot see, and new occurrences stay unsigned", async () => {
  const event = await createEvent(author, { hostIds: [author.id, cohost.id] });
  await hideAuthor(event.id);
  // What the co-host sees and sends back is the list without the author.
  const edited = await ok(cohost.key, "PATCH", `/events/${event.id}`, { hostIds: [cohost.id] });
  expect(hostIds(edited)).toEqual([cohost.id]);
  expect(hostIds(await ok(s.keys.admin, "GET", `/events/${event.id}`)).sort()).toEqual([author.id, cohost.id].sort());
  // Someone who sees everyone may still take them off.
  await ok(spaceModerator.key, "PATCH", `/events/${event.id}`, { hostIds: [cohost.id] });
  expect(hostIds(await ok(s.keys.admin, "GET", `/events/${event.id}`))).toEqual([cohost.id]);
  await ok(spaceModerator.key, "PATCH", `/events/${event.id}`, { hostIds: [author.id, cohost.id] });

  await ok(cohost.key, "PATCH", `/events/${event.id}`, { scope: "following", recurrence: { freq: "weekly", interval: 1, count: 3 } });
  const [row] = await db.select().from(schema.events).where(eq(schema.events.postId, event.id));
  const series = await db.select().from(schema.events).where(eq(schema.events.seriesId, row!.seriesId!));
  expect(series).toHaveLength(3);
  for (const occurrence of series) {
    const seen = await ok(member.key, "GET", `/events/${occurrence.postId}`);
    expect(hostIds(seen)).toEqual([cohost.id]);
    namesNobody(seen);
    expect(hostIds(await ok(author.key, "GET", `/events/${occurrence.postId}`)).sort()).toEqual([author.id, cohost.id].sort());
  }
});
