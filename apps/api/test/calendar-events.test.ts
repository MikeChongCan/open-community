import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, eq, inArray } from "drizzle-orm";
import { buildWeeklyDigest, eventCalendarToken, formatEventTime, issueApiKey, reconcileEventInvitations, sendEventReminders, syncEventMembership } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { translate } from "@terminus/i18n/server";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** Server text as members of the test community read it (its default language, zh-CN), whatever the catalogs hold. */
const zh = (id: string, values?: Record<string, unknown>) => translate("zh-CN", { id }, values);

/**
 * Events (#15, with #14's invitation rules): capacity and the waitlist, invitations only on publish (late joiners
 * invited, leavers withdrawn), edits that notify attendees, restricted RSVP, reminders sent once, recurrence,
 * public RSVP, and the .ics output and feeds.
 */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const secret = "test-calendar-secret";
const app = createApp(db, [], { webUrl: "https://example.test", secret });
let s: Awaited<ReturnType<typeof seed>>;
let admin: string;
let n = 0;

async function call(key: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await app.fetch(
    new Request(path.startsWith("/api/") ? `http://test${path}` : `http://test/api/v1${path}`, {
      method,
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json, text, headers: res.headers };
}

const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const HOUR = 3_600_000;
const inHours = (h: number) => new Date(Date.now() + h * HOUR).toISOString();

async function member(name: string, opts: { timezone?: string } = {}) {
  const [actor] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", handle: `${name.toLowerCase()}${n++}`, displayName: name, role: "member", timezone: opts.timezone })
    .returning();
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

async function eventSpace(opts: { rsvpMode?: "self" | "auto" | "invited"; visibility?: "open" | "private" | "secret" } = {}) {
  const r = await call(admin, "POST", "/spaces", { type: "events", name: `活动 ${n++}`, visibility: opts.visibility ?? "open", eventSettings: { rsvpMode: opts.rsvpMode ?? "self" } });
  expect(r.status).toBe(200);
  expect(r.json.eventSettings.rsvpMode).toBe(opts.rsvpMode ?? "self");
  return r.json.id as string;
}

async function createEvent(spaceId: string, extra: Record<string, unknown> = {}, key = admin) {
  const r = await call(key, "POST", "/events", {
    spaceId,
    title: `读书会 ${n++}`,
    body: doc("一起读第 5 章"),
    startsAt: inHours(48),
    endsAt: inHours(49.5),
    timezone: "Asia/Shanghai",
    location: { type: "online", url: "https://zoom.example/j/1" },
    ...extra,
  });
  if (r.status !== 200) console.log(r.json);
  expect(r.status).toBe(200);
  return r.json;
}

const notificationsOf = (actorId: string, type: string) =>
  db.select().from(schema.notifications).where(and(eq(schema.notifications.recipientId, actorId), eq(schema.notifications.type, type)));

beforeAll(async () => {
  s = await seed(db, `events-${Date.now()}`);
  admin = s.keys.admin;
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());

test("capacity: a full event puts RSVPs on the waitlist and a freed seat promotes the next person", async () => {
  const spaceId = await eventSpace();
  const [a, b, c] = [await member("Ann"), await member("Ben"), await member("Cai")];
  for (const m of [a, b, c]) expect((await call(m.key, "POST", `/spaces/${spaceId}/join`)).status).toBe(200);
  const ev = await createEvent(spaceId, { capacity: 2 });
  expect(ev.full).toBe(false);
  // The link is only for people going (and hosts).
  const before = await call(a.key, "GET", `/events/${ev.id}`);
  expect(before.json.location.url).toBeNull();
  expect(before.json.location.urlHidden).toBe(true);

  expect((await call(a.key, "POST", `/events/${ev.id}/rsvp`, { status: "going" })).json.status).toBe("going");
  expect((await call(b.key, "POST", `/events/${ev.id}/rsvp`, { status: "going" })).json.status).toBe("going");
  const third = await call(c.key, "POST", `/events/${ev.id}/rsvp`, { status: "going" });
  expect(third.json.status).toBe("waitlist");
  expect(third.json.event.full).toBe(true);
  expect(third.json.event.waitlistCount).toBe(1);
  expect((await call(a.key, "GET", `/events/${ev.id}`)).json.location.url).toBe("https://zoom.example/j/1");
  expect(await notificationsOf(a.id, "event.confirmed")).toHaveLength(1);

  // Ann gives up her seat: Cai is let in from the waitlist and told.
  expect((await call(a.key, "POST", `/events/${ev.id}/rsvp`, { status: "not_going" })).json.status).toBe("not_going");
  expect((await call(c.key, "GET", `/events/${ev.id}`)).json.viewer.rsvp).toBe("going");
  expect(await notificationsOf(c.id, "event.promoted")).toHaveLength(1);
  // Coming back means the waitlist now.
  expect((await call(a.key, "POST", `/events/${ev.id}/rsvp`, { status: "going" })).json.status).toBe("waitlist");

  // Raising the capacity lets the waitlist in.
  await call(admin, "PATCH", `/events/${ev.id}`, { capacity: 5 });
  expect((await call(a.key, "GET", `/events/${ev.id}`)).json.viewer.rsvp).toBe("going");

  const attendees = await call(b.key, "GET", `/events/${ev.id}/attendees`);
  expect(attendees.json.items.filter((i: any) => i.status === "going")).toHaveLength(3);
});

test("invitations: sent only on publish, late joiners are invited, leavers lose invitations and RSVPs", async () => {
  const spaceId = await eventSpace({ rsvpMode: "invited" });
  const early = await member("Early");
  await call(early.key, "POST", `/spaces/${spaceId}/join`);
  const draft = await createEvent(spaceId, { draft: true, capacity: 1 });
  expect(draft.status).toBe("draft");
  // A draft sends nothing.
  expect(await notificationsOf(early.id, "event.invited")).toHaveLength(0);
  expect((await call(admin, "POST", `/posts/${draft.id}/publish`, {})).status).toBe(200);
  const invited = await notificationsOf(early.id, "event.invited");
  expect(invited).toHaveLength(1);
  expect(invited[0]!.subjectType).toBe("event");
  expect((await call(early.key, "GET", `/events/${draft.id}`)).json.viewer.invited).toBe(true);

  // Joining later: the trigger puts the join on the outbox, and the handler invites them.
  const late = await member("Late");
  await call(late.key, "POST", `/spaces/${spaceId}/join`);
  const queued = await db.select().from(schema.outboxEvents).where(eq(schema.outboxEvents.type, "events.member_joined"));
  expect(queued.some((e) => e.payload.actorId === late.id && e.payload.subjectId === spaceId)).toBe(true);
  expect(await syncEventMembership(db, spaceId, late.id)).toEqual({ invited: 1, withdrawn: 0 });
  expect(await notificationsOf(late.id, "event.invited")).toHaveLength(1);
  // Idempotent: delivering the same event again changes nothing.
  expect(await syncEventMembership(db, spaceId, late.id)).toEqual({ invited: 0, withdrawn: 0 });

  // Early takes the only seat, Late waits; Early leaves the space: invitation and RSVP withdrawn, Late gets the seat.
  await call(early.key, "POST", `/events/${draft.id}/rsvp`, { status: "going" });
  expect((await call(late.key, "POST", `/events/${draft.id}/rsvp`, { status: "going" })).json.status).toBe("waitlist");
  await call(early.key, "POST", `/spaces/${spaceId}/leave`);
  const left = await db.select().from(schema.outboxEvents).where(eq(schema.outboxEvents.type, "events.member_left"));
  expect(left.some((e) => e.payload.actorId === early.id)).toBe(true);
  expect((await syncEventMembership(db, spaceId, early.id)).withdrawn).toBe(2);
  const gone = await db.select().from(schema.eventInvitations).where(and(eq(schema.eventInvitations.eventId, draft.id), eq(schema.eventInvitations.actorId, early.id)));
  expect(gone).toHaveLength(0);
  expect((await call(late.key, "GET", `/events/${draft.id}`)).json.viewer.rsvp).toBe("going");

  // The sweep catches members added without going through the outbox handler.
  const quiet = await member("Quiet");
  await db.insert(schema.spaceMembers).values({ spaceId, actorId: quiet.id });
  expect(await reconcileEventInvitations(db, { spaceId })).toBeGreaterThanOrEqual(1);
  expect(await notificationsOf(quiet.id, "event.invited")).toHaveLength(1);
});

test("a host or hand-picked guest who can no longer see the space does not keep a seat", async () => {
  for (const [visibility, kept] of [["private", false], ["open", true]] as const) {
    const spaceId = await eventSpace();
    const guest = await member("Picked");
    const next = await member("Next");
    for (const m of [guest, next]) await call(m.key, "POST", `/spaces/${spaceId}/join`);
    const ev = await createEvent(spaceId, { capacity: 1 });
    await db.insert(schema.eventInvitations).values({ eventId: ev.id, actorId: guest.id, source: "manual" });
    expect((await call(guest.key, "POST", `/events/${ev.id}/rsvp`, { status: "going" })).json.status).toBe("going");
    expect((await call(next.key, "POST", `/events/${ev.id}/rsvp`, { status: "going" })).json.status).toBe("waitlist");
    await db.update(schema.spaces).set({ visibility }).where(eq(schema.spaces.id, spaceId));
    await db.delete(schema.spaceMembers).where(and(eq(schema.spaceMembers.spaceId, spaceId), eq(schema.spaceMembers.actorId, guest.id)));
    // The sweep and the outbox handler answer alike.
    await reconcileEventInvitations(db, { spaceId });
    expect((await call(next.key, "GET", `/events/${ev.id}`)).json.viewer.rsvp).toBe(kept ? "waitlist" : "going");
    expect((await syncEventMembership(db, spaceId, guest.id)).withdrawn).toBe(0);
  }
});

test("auto-RSVP marks space members going while seats last", async () => {
  const spaceId = await eventSpace({ rsvpMode: "auto" });
  const people = [await member("Auto1"), await member("Auto2"), await member("Auto3")];
  for (const m of people) await call(m.key, "POST", `/spaces/${spaceId}/join`);
  const ev = await createEvent(spaceId, { capacity: 2 });
  // The admin created the space (a member as its admin), so two seats go to the first two members.
  const rows = await db.select().from(schema.eventRsvps).where(eq(schema.eventRsvps.eventId, ev.id));
  expect(rows.filter((r) => r.status === "going" && r.auto)).toHaveLength(2);
  const detail = await call(people[2]!.key, "GET", `/events/${ev.id}`);
  expect(detail.json.full).toBe(true);
  expect(detail.json.viewer.invited).toBe(true);
});

test("editing the time or place notifies people going, not everyone", async () => {
  const spaceId = await eventSpace();
  const [going, other] = [await member("Going"), await member("Other")];
  for (const m of [going, other]) await call(m.key, "POST", `/spaces/${spaceId}/join`);
  const ev = await createEvent(spaceId);
  await call(going.key, "POST", `/events/${ev.id}/rsvp`, { status: "going" });
  // A description change says nothing.
  await call(admin, "PATCH", `/events/${ev.id}`, { body: doc("新的说明") });
  expect(await notificationsOf(going.id, "event.updated")).toHaveLength(0);
  const moved = await call(admin, "PATCH", `/events/${ev.id}`, { startsAt: inHours(72), endsAt: inHours(73) });
  expect(moved.status).toBe(200);
  expect(new Date(moved.json.startsAt).getTime()).toBeGreaterThan(new Date(ev.startsAt).getTime());
  const told = await notificationsOf(going.id, "event.updated");
  expect(told).toHaveLength(1);
  expect(told[0]!.data.changed).toEqual(["time"]);
  expect(await notificationsOf(other.id, "event.updated")).toHaveLength(0);
  // Members cannot edit someone else's event.
  expect((await call(going.key, "PATCH", `/events/${ev.id}`, { capacity: 3 })).status).toBe(403);
});

test("restricted RSVP: visible to all, RSVP only for an access group or level; hosts and invitees bypass", async () => {
  const spaceId = await eventSpace();
  const [vip, low, guest, host] = [await member("Vip"), await member("Low"), await member("Invitee"), await member("Host")];
  for (const m of [vip, low, guest, host]) await call(m.key, "POST", `/spaces/${spaceId}/join`);
  const [group] = await db.insert(schema.accessGroups).values({ communityId: s.communityId, name: `VIP ${n++}` }).returning();
  await db.insert(schema.accessGroupMembers).values({ accessGroupId: group!.id, actorId: vip.id });
  const ev = await createEvent(spaceId, { rsvpRestriction: { accessGroupIds: [group!.id], minLevel: 3 }, hostIds: [s.actors.admin.id, host.id], inviteeIds: [guest.id] });

  const seen = await call(low.key, "GET", `/events/${ev.id}`);
  expect(seen.status).toBe(200);
  expect(seen.json.rsvpGate.code).toBe("restricted");
  expect(seen.json.rsvpGate.reason).toContain(group!.name);
  expect(seen.json.rsvpGate.reason).toBe(zh("Only members of {groups} or members at level {level} and above can register", { groups: group!.name, level: 3 }));
  expect((await call(low.key, "POST", `/events/${ev.id}/rsvp`, { status: "going" })).status).toBe(403);
  expect((await call(vip.key, "POST", `/events/${ev.id}/rsvp`, { status: "going" })).json.status).toBe("going");
  expect((await call(guest.key, "GET", `/events/${ev.id}`)).json.rsvpGate).toBeNull();
  expect((await call(guest.key, "POST", `/events/${ev.id}/rsvp`, { status: "going" })).json.status).toBe("going");
  expect((await call(host.key, "POST", `/events/${ev.id}/rsvp`, { status: "going" })).json.status).toBe("going");
  // Levels open it too.
  await db.insert(schema.memberPoints).values({ actorId: low.id, communityId: s.communityId, points: 100, level: 3 }).onConflictDoUpdate({ target: schema.memberPoints.actorId, set: { level: 3 } });
  expect((await call(low.key, "POST", `/events/${ev.id}/rsvp`, { status: "going" })).json.status).toBe("going");

  // Non-members of the space see the event but are asked to join first.
  const outsider = await member("Outsider");
  expect((await call(outsider.key, "GET", `/events/${ev.id}`)).json.rsvpGate.code).toBe("join_space");
});

test("reminders: default 24h and custom ones, rendered in each member's time zone, sent once", async () => {
  const spaceId = await eventSpace();
  const [ny, sh, no] = [await member("Nyc", { timezone: "America/New_York" }), await member("Sha", { timezone: "Asia/Shanghai" }), await member("Nope")];
  for (const m of [ny, sh, no]) await call(m.key, "POST", `/spaces/${spaceId}/join`);
  // A year of its own, so reminders of earlier runs in the shared database are not due at the same time.
  const start = new Date(Date.UTC(2040 + Math.floor(Math.random() * 400), 2, 3, 12, 0));
  const ev = await createEvent(spaceId, {
    startsAt: start.toISOString(),
    endsAt: new Date(start.getTime() + HOUR).toISOString(),
    reminders: [{ subject: "{活动} 别错过", body: "{名字}：{开始时间} 开始（{时区}）", offsetMinutes: 60, audience: "not_going" }],
  });
  for (const m of [ny, sh]) await call(m.key, "POST", `/events/${ev.id}/rsvp`, { status: "going" });
  await call(no.key, "POST", `/events/${ev.id}/rsvp`, { status: "not_going" });

  // An agent adds a recap, sent as itself; hosts see it with its sender.
  const [agent] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "agent", handle: `recap${n++}`, displayName: "摘要员" }).returning();
  const agentKey = await issueApiKey(db, { actorId: agent!.id, name: "recap", scopes: { actions: ["events.reminders", "events.read", "posts.read", "spaces.read"] } });
  const recap = await call(agentKey, "POST", `/events/${ev.id}/reminders`, { subject: "会后纪要：{活动}", body: "要点……", anchor: "end", offsetMinutes: -60, audience: "going" });
  expect(recap.status).toBe(200);
  const reminders = (await call(admin, "GET", `/events/${ev.id}`)).json.reminders;
  expect(reminders).toHaveLength(3);
  expect(reminders[0].isDefault).toBe(true);
  expect(reminders.find((r: any) => r.subject.startsWith("会后纪要")).sender.kind).toBe("agent");
  // A member who is not a host cannot.
  expect((await call(ny.key, "POST", `/events/${ev.id}/reminders`, { subject: "x", body: "y", offsetMinutes: 10 })).status).toBe(403);

  // 23 hours before: the default reminder (to people going) goes out, once.
  const at = new Date(start.getTime() - 23 * HOUR);
  expect(await sendEventReminders(db, { now: at })).toBe(2);
  expect(await sendEventReminders(db, { now: at })).toBe(0);
  const [nyReminder] = await notificationsOf(ny.id, "event.reminder");
  expect(nyReminder!.data.subject).toContain(zh("Event reminder: {event}", { event: "" }).trim());
  expect(String(nyReminder!.data.body)).toContain(formatEventTime(start, "America/New_York", { locale: "zh-CN" }));
  expect(formatEventTime(start, "America/New_York", { locale: "zh-CN" })).toMatch(/^3月3日 周. 07:00$/);
  const [shReminder] = await notificationsOf(sh.id, "event.reminder");
  expect(String(shReminder!.data.body)).toContain(formatEventTime(start, "Asia/Shanghai", { locale: "zh-CN" }));
  expect(formatEventTime(start, "Asia/Shanghai", { locale: "zh-CN" })).toMatch(/^3月3日 周. 20:00$/);
  expect(await notificationsOf(no.id, "event.reminder")).toHaveLength(0);

  // An hour before: the custom one, to people not going.
  expect(await sendEventReminders(db, { now: new Date(start.getTime() - 30 * 60_000) })).toBe(1);
  const [custom] = await notificationsOf(no.id, "event.reminder");
  expect(String(custom!.data.body)).toContain("Nope");

  // Moving the event sends the reminders again for the new time.
  await call(admin, "PATCH", `/events/${ev.id}`, { startsAt: new Date(start.getTime() + 48 * HOUR).toISOString() });
  expect(await sendEventReminders(db, { now: new Date(start.getTime() + 25 * HOUR) })).toBe(2);

  // The recap an hour after the end, labelled with the agent (and the custom one again, for the new time).
  const end = new Date(start.getTime() + 49 * HOUR);
  expect(await sendEventReminders(db, { now: new Date(end.getTime() + 61 * 60_000) })).toBe(3);
  const recaps = (await notificationsOf(sh.id, "event.reminder")).filter((r) => String(r.data.subject).startsWith("会后纪要"));
  expect(recaps).toHaveLength(1);
  expect(recaps[0]!.data.sentBy).toBe("摘要员");
  expect(recaps[0]!.actorId).toBe(agent!.id);
});

test("recurrence: occurrences are materialized; edit and cancel this and following", async () => {
  const spaceId = await eventSpace();
  const start = new Date(Date.UTC(2040 + Math.floor(Math.random() * 400), 0, 6, 12, 0));
  const first = await createEvent(spaceId, {
    startsAt: start.toISOString(),
    endsAt: new Date(start.getTime() + HOUR).toISOString(),
    recurrence: { freq: "weekly", interval: 1, count: 4 },
  });
  expect(first.series.occurrence).toBe(0);
  const list = await call(admin, "GET", `/events?spaceId=${spaceId}&filter=upcoming`);
  expect(list.json.items).toHaveLength(4);
  const starts = list.json.items.map((e: any) => new Date(e.startsAt).getTime());
  expect(starts).toEqual([0, 1, 2, 3].map((i) => start.getTime() + i * 7 * 24 * HOUR));
  // Members only hear about the series once (later occurrences stay quiet).
  const third = list.json.items[2];
  // Move the third and fourth an hour later.
  const moved = await call(admin, "PATCH", `/events/${third.id}`, { scope: "following", startsAt: new Date(starts[2] + HOUR).toISOString() });
  expect(moved.status).toBe(200);
  const after = (await call(admin, "GET", `/events?spaceId=${spaceId}`)).json.items.map((e: any) => new Date(e.startsAt).getTime());
  expect(after).toEqual([starts[0], starts[1], starts[2] + HOUR, starts[3] + HOUR]);
  // A calendar range returns what overlaps it.
  const range = await call(admin, "GET", `/events?spaceId=${spaceId}&from=${new Date(starts[1]).toISOString()}&to=${new Date(starts[2]).toISOString()}`);
  expect(range.json.items).toHaveLength(1);
  // Cancel the second and the rest.
  const cancelled = await call(admin, "DELETE", `/events/${list.json.items[1].id}`, { scope: "following" });
  expect(cancelled.json.deleted).toBe(3);
  expect((await call(admin, "GET", `/events?spaceId=${spaceId}`)).json.items).toHaveLength(1);
  // A rule must end.
  expect((await call(admin, "POST", "/events", { spaceId, title: "x", body: doc("x"), startsAt: inHours(5), endsAt: inHours(6), timezone: "Asia/Shanghai", location: { type: "tbd" }, recurrence: { freq: "daily" } })).status).toBe(400);
});

test("public RSVP: opt-in per event, name and email, waitlist, rate-limited, cancel link", async () => {
  const spaceId = await eventSpace();
  const closed = await createEvent(spaceId);
  expect((await call(null, "GET", `/api/public/events/${closed.id}`)).status).toBe(404);
  const ev = await createEvent(spaceId, { publicRsvp: true, capacity: 1 });
  const page = await call(null, "GET", `/api/public/events/${ev.id}`);
  expect(page.status).toBe(200);
  expect(page.json.title).toBe(ev.title);
  expect(JSON.stringify(page.json)).not.toContain("zoom.example");

  const ip = { "x-forwarded-for": `test-${crypto.randomUUID()}` };
  const first = await call(null, "POST", `/api/public/events/${ev.id}/rsvp`, { name: "访客甲", email: "a@visitor.test" }, ip);
  expect(first.json.status).toBe("going");
  // The same email again keeps the RSVP.
  expect((await call(null, "POST", `/api/public/events/${ev.id}/rsvp`, { name: "访客甲", email: "A@visitor.test" }, ip)).json.status).toBe("going");
  expect((await call(null, "POST", `/api/public/events/${ev.id}/rsvp`, { name: "访客乙", email: "b@visitor.test" }, ip)).json.status).toBe("waitlist");
  expect((await call(null, "POST", `/api/public/events/${ev.id}/rsvp`, { name: "", email: "nope" }, ip)).status).toBe(400);
  for (let i = 0; i < 3; i++) await call(null, "POST", `/api/public/events/${ev.id}/rsvp`, { name: `访客${i}`, email: `c${i}@visitor.test` }, ip);
  const limited = await call(null, "POST", `/api/public/events/${ev.id}/rsvp`, { name: "访客丙", email: "z@visitor.test" }, ip);
  expect(limited.status).toBe(429);
  // A confirmation email is queued for the worker.
  const [guest] = await db.select().from(schema.eventGuests).where(and(eq(schema.eventGuests.eventId, ev.id), eq(schema.eventGuests.email, "a@visitor.test")));
  const queued = await db.select().from(schema.outboxEvents).where(eq(schema.outboxEvents.type, "events.guest_email"));
  expect(queued.some((q) => (q.payload.guestIds as string[]).includes(guest!.id))).toBe(true);
  // Hosts see guests' emails; members only their names.
  expect((await call(admin, "GET", `/events/${ev.id}/attendees`)).json.guests[0].email).toBe("a@visitor.test");
  const m = await member("Peek");
  expect((await call(m.key, "GET", `/events/${ev.id}/attendees`)).json.guests[0].email).toBeNull();
  // Cancelling frees the seat for the waitlist.
  expect((await call(null, "POST", `/api/public/event-guests/${guest!.token}/cancel`)).status).toBe(200);
  const [b] = await db.select().from(schema.eventGuests).where(and(eq(schema.eventGuests.eventId, ev.id), eq(schema.eventGuests.email, "b@visitor.test")));
  expect(b!.status).toBe("going");
  // Not in secret spaces.
  const secret = await eventSpace({ visibility: "secret" });
  const r = await call(admin, "POST", "/events", { spaceId: secret, title: "x", body: doc("x"), startsAt: inHours(5), endsAt: inHours(6), timezone: "Asia/Shanghai", location: { type: "tbd" }, publicRsvp: true });
  expect(r.status).toBe(400);
});

test("calendars: .ics download, Google link, personal and space feeds behind a secret token", async () => {
  const spaceId = await eventSpace();
  const m = await member("Cal");
  await call(m.key, "POST", `/spaces/${spaceId}/join`);
  const ev = await createEvent(spaceId, { title: "杭州线下见面会, 第一期", location: { type: "in_person", address: "西湖区; 某路 1 号" } });
  const other = await createEvent(spaceId);
  const ics = await call(m.key, "GET", `/events/${ev.id}/ics`);
  expect(ics.json.content).toContain("BEGIN:VEVENT");
  expect(ics.json.content).toContain(`UID:${ev.id}@terminus`);
  expect(ics.json.content).toContain("SUMMARY:杭州线下见面会\\, 第一期");
  expect(ics.json.content).toContain("LOCATION:西湖区\\; 某路 1 号");
  expect(ics.json.content).toMatch(/DTSTART:\d{8}T\d{6}Z/);
  expect(ics.json.content.split("\r\n").every((l: string) => new TextEncoder().encode(l).length <= 75)).toBe(true);
  expect((await call(m.key, "GET", `/events/${ev.id}`)).json.googleCalendarUrl).toContain("calendar.google.com");

  const feeds = await call(m.key, "GET", "/events/calendar-feeds");
  expect(feeds.status).toBe(200);
  await call(m.key, "POST", `/events/${ev.id}/rsvp`, { status: "going" });
  const personal = await call(null, "GET", feeds.json.personal);
  expect(personal.status).toBe(200);
  expect(personal.headers.get("content-type")).toContain("text/calendar");
  expect(personal.text).toContain(ev.id);
  expect(personal.text).not.toContain(other.id);
  const spaceFeed = feeds.json.spaces.find((f: any) => f.spaceId === spaceId);
  const all = await call(null, "GET", spaceFeed.path);
  expect(all.text).toContain(other.id);
  // A secret space the member is not in has no feed.
  const secret = await eventSpace({ visibility: "secret" });
  expect((await call(null, "GET", `${feeds.json.personal}?space=${secret}`)).status).toBe(404);
  // Resetting the token ends old subscriptions.
  const reset = await call(m.key, "POST", "/events/calendar-feeds/reset");
  expect(reset.json.personal).not.toBe(feeds.json.personal);
  expect((await call(null, "GET", feeds.json.personal)).status).toBe(404);

  // The weekly digest's events section lists upcoming events, in the member's time zone.
  const [actor] = await db.select().from(schema.actors).where(eq(schema.actors.id, m.id));
  const digest = await buildWeeklyDigest(db, actor!);
  const mine = digest.events?.find((e) => e.id === ev.id);
  expect(mine?.rsvp).toBe("going");
  expect(mine?.when).toContain("GMT+8");
});

test("add to Apple Calendar: one event's .ics behind the member's token; community and member time zones", async () => {
  const spaceId = await eventSpace();
  const m = await member("Apple", { timezone: "America/Edmonton" });
  const ev = await createEvent(spaceId, { title: "Apple 日历", timezone: "Asia/Shanghai" });
  const other = await createEvent(spaceId);
  const detail = (await call(m.key, "GET", `/events/${ev.id}`)).json;
  expect(detail.timezone).toBe("Asia/Shanghai");
  expect(detail.calendarPath).toMatch(/^\/api\/public\/event-calendar\/[\w.-]+\.ics$/);
  const feeds = (await call(m.key, "GET", "/events/calendar-feeds")).json;
  expect(detail.calendarPath).not.toContain(feeds.personal.split("/").pop().replace(".ics", ""));
  // Not RSVPed: the single-event file still works (it is "add to calendar", not the member's feed).
  const one = await call(null, "GET", detail.calendarPath);
  expect(one.status).toBe(200);
  expect(one.headers.get("content-type")).toContain("text/calendar");
  expect(one.text).toContain(`UID:${ev.id}@terminus`);
  expect(one.text).not.toContain(other.id);
  const token = detail.calendarPath.split("/").pop().replace(/\.ics$/, "");
  const [payload, signature] = token.split(".");
  for (const value of [`${m.id}.${other.id}`, `${s.actors.admin.id}.${ev.id}`]) {
    const forged = `${Buffer.from(value).toString("base64url")}.${signature}`;
    expect((await call(null, "GET", `/api/public/event-calendar/${forged}.ics`)).status).toBe(404);
  }
  expect(payload).toBeTruthy();
  // Old single-event links still work.
  expect((await call(null, "GET", `${feeds.personal}?event=${ev.id}`)).status).toBe(200);
  const privateSpace = await eventSpace({ visibility: "secret" });
  // Grant membership directly because secret spaces are not self-joinable.
  await db.insert(schema.spaceMembers).values({ spaceId: privateSpace, actorId: m.id }).onConflictDoNothing();
  const privateEvent = await createEvent(privateSpace);
  const privatePath = `/api/public/event-calendar/${eventCalendarToken(secret, m.id, privateEvent.id)}.ics`;
  expect((await call(null, "GET", privatePath)).status).toBe(200);
  await db.delete(schema.spaceMembers).where(and(eq(schema.spaceMembers.spaceId, privateSpace), eq(schema.spaceMembers.actorId, m.id)));
  expect((await call(null, "GET", privatePath)).status).toBe(404);

  // Community time zone: admins set it; everyone reads it on /me next to their own.
  expect((await call(admin, "PUT", "/community/settings", { timezone: "Mars/Olympus" })).status).toBe(400);
  expect((await call(admin, "PUT", "/community/settings", { timezone: "Asia/Shanghai" })).json.timezone).toBe("Asia/Shanghai");
  expect((await call(m.key, "PUT", "/community/settings", { timezone: "UTC" })).status).toBe(403);
  const me = (await call(m.key, "GET", "/me")).json;
  expect(me.community.timezone).toBe("Asia/Shanghai");
  expect(me.timezone).toBe("America/Edmonton");
});

test("events are posts: comments work, and a secret space's events are 404 for outsiders", async () => {
  const secret = await eventSpace({ visibility: "secret" });
  const ev = await createEvent(secret);
  const outsider = await member("Out");
  expect((await call(outsider.key, "GET", `/events/${ev.id}`)).status).toBe(404);
  expect((await call(outsider.key, "GET", `/events?filter=upcoming`)).json.items.some((e: any) => e.id === ev.id)).toBe(false);
  const comment = await call(admin, "POST", `/posts/${ev.id}/comments`, { body: doc("我会准时到") });
  expect(comment.status).toBe(200);
  // Notification links lead to the event page.
  const rows = await db.select().from(schema.notifications).where(inArray(schema.notifications.type, ["event.invited", "event.confirmed"])).limit(1);
  expect(rows.every((r) => r.subjectType === "event")).toBe(true);
});

test("feed hydrates event details and viewer RSVP alongside ordinary posts", async () => {
  const spaceId = await eventSpace();
  const m = await member("FeedEvent");
  await call(m.key, "POST", `/spaces/${spaceId}/join`);
  const ev = await createEvent(spaceId);
  await call(m.key, "POST", `/events/${ev.id}/rsvp`, { status: "going" });
  const normalSpace = (await call(admin, "POST", "/spaces", { name: `Feed ${n++}` })).json.id;
  await call(m.key, "POST", `/spaces/${normalSpace}/join`);
  const normal = (await call(admin, "POST", `/spaces/${normalSpace}/posts`, { title: "Normal", body: doc("text") })).json;
  const feed = (await call(m.key, "GET", "/feed")).json.items;
  expect(feed.find((p: any) => p.id === ev.id).event).toMatchObject({ timezone: "Asia/Shanghai", rsvp: "going", location: { type: "online", url: null } });
  expect(feed.find((p: any) => p.id === normal.id).event).toBeNull();
});
