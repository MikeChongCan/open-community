import { beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { createApp } from "@terminus/api/app";
import { composeEventHandlers } from "@terminus/api/modules";
import { seed } from "@terminus/api/seed";
import { admitMember, createMailer, deleteMyAccount, EmailSendError, drainOutboxUntilEmpty, suppressEmail, type Ctx, type DomainEvent, type OutgoingEmail } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import newsletter from "./index";
import { newsletterBroadcastRecipients, newsletterBroadcasts, newsletterErased, newsletterPurchases, newsletterSettings, newsletterSubscribers } from "./schema";
import { audienceSize, deliverBroadcasts, sendConfirmations, setMemberSubscription, startBroadcast, STALE_CLAIM_MS, unsubscribeToken } from "./service";

// Requires core and module migrations: TERMINUS_MODULES=@terminus/newsletter bun --filter @terminus/api migrate
const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const secret = "newsletter-test-secret";
const webUrl = "https://web.test";
const app = createApp(db, [newsletter], { secret, webUrl });
let s: Awaited<ReturnType<typeof seed>>;
let slug: string;

/** The real mailer (template, List-Unsubscribe headers, suppression) over a transport that keeps what it is handed. */
function outbox(fail?: (m: OutgoingEmail) => boolean | Promise<boolean>) {
  const sent: OutgoingEmail[] = [];
  const sendEmail = createMailer({
    db,
    from: "news@web.test",
    transport: {
      name: "test",
      async send(m) {
        if (await fail?.(m)) throw new Error("provider unavailable");
        sent.push(m);
      },
    },
  });
  return { sent, deps: { db, sendEmail, webUrl, secret }, to: (email: string) => sent.filter((m) => m.to === email) };
}

const call = async (key: string, method: string, path: string, body?: unknown) => {
  const res = await app.fetch(
    new Request(`http://test/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
};

let ipCounter = 0;
const publicCall = async (method: string, path: string, body?: unknown, ip = `10.0.0.${++ipCounter}`) => {
  const res = await app.fetch(
    new Request(`http://test/api/public/newsletter${path}`, {
      method,
      headers: { "content-type": "application/json", "x-terminus-client-ip": ip },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, text: await res.text() };
};

const subscriber = async (email: string, communityId = s.communityId) => {
  const [row] = await db.select().from(newsletterSubscribers).where(and(eq(newsletterSubscribers.communityId, communityId), eq(newsletterSubscribers.email, email)));
  return row ?? null;
};

const event = (type: string, fields: Partial<DomainEvent> & { payload?: Record<string, unknown> }): DomainEvent => ({
  id: crypto.randomUUID(),
  type,
  communityId: s.communityId,
  actorId: "",
  subjectType: "",
  subjectId: "",
  payload: {},
  createdAt: new Date(),
  ...fields,
});
const handle = async (e: DomainEvent) => {
  for (const h of newsletter.events[e.type as keyof typeof newsletter.events]) await h(e, { db });
};

const unique = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@example.com`;

async function confirmedViaForm(email: string, mail = outbox()) {
  expect((await publicCall("POST", "/subscribe", { email, community: slug })).status).toBe(202);
  await sendConfirmations(mail.deps);
  const link = mail.to(email.toLowerCase()).at(-1)!.text.match(/\/subscribe\/confirm\/(\S+)/)![1]!;
  return { token: link, mail };
}

async function drainBroadcasts(deps: ReturnType<typeof outbox>["deps"]) {
  for (let i = 0; i < 20; i++) {
    const r = await deliverBroadcasts(deps);
    if (r.sent === 0 && r.started === 0) return;
  }
}

beforeAll(async () => {
  slug = `nl-${Date.now()}`;
  s = await seed(db, slug);
  await call(s.keys.admin, "PUT", "/newsletter/settings", { postalAddress: "1 Main St\nSpringfield", sendRatePerMinute: 10_000 });
});

test("sign up, confirm, receive a broadcast, unsubscribe in one click", async () => {
  const email = unique("Reader").replace("Reader", "READER");
  const { token, mail } = await confirmedViaForm(email);
  const normalized = email.toLowerCase();
  expect((await subscriber(normalized))?.status).toBe("pending");
  expect(mail.to(normalized)[0]!.subject).toContain("Demo Community");

  // Opening the link (what mail scanners do) only shows what it confirms; the page's button confirms.
  const opened = await publicCall("GET", `/confirm/${token}`);
  expect(JSON.parse(opened.text)).toEqual({ status: "pending", communityName: "Demo Community", email: `${normalized[0]}***@example.com` });
  expect((await subscriber(normalized))?.status).toBe("pending");

  const confirmed = await publicCall("POST", `/confirm/${token}`);
  expect(confirmed.status).toBe(200);
  expect(JSON.parse(confirmed.text)).toEqual({ status: "confirmed", communityName: "Demo Community" });
  expect((await publicCall("POST", `/confirm/${token}`)).status).toBe(200);
  const row = await subscriber(normalized);
  expect(row).toMatchObject({ status: "confirmed", source: "form" });
  expect(row?.confirmedAt).toBeInstanceOf(Date);

  const draft = await call(s.keys.admin, "POST", "/newsletter/broadcasts", { subject: "Week 1", body: "Hello **readers**. [Read more](https://example.com/w1)" });
  expect(draft.json.status).toBe("draft");
  const preview = await call(s.keys.admin, "GET", `/newsletter/broadcasts/${draft.json.id}/preview`);
  expect(preview.json.html).toContain("<strong>readers</strong>");
  expect(preview.json.html).toContain("1 Main St");
  const sending = await call(s.keys.admin, "POST", `/newsletter/broadcasts/${draft.json.id}/send`, {});
  expect(sending.json.status).toBe("sending");

  await drainBroadcasts(mail.deps);
  const [got, ...more] = mail.to(normalized).filter((m) => m.subject === "Week 1");
  expect(more).toHaveLength(0);
  expect(got!.html).toContain('<a href="https://example.com/w1">Read more</a>');
  expect(got!.text).toContain("Springfield");
  expect(got!.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
  const oneClick = got!.headers["List-Unsubscribe"]!.slice(1, -1);
  expect(oneClick.startsWith(`${webUrl}/api/public/newsletter/unsubscribe/`)).toBe(true);
  expect(got!.text).toContain(`${webUrl}/newsletter/unsubscribe/`);

  const stats = await call(s.keys.admin, "GET", `/newsletter/broadcasts/${draft.json.id}`);
  expect(stats.json.status).toBe("sent");
  expect(stats.json.stats.sent).toBeGreaterThanOrEqual(1);

  const path = new URL(oneClick).pathname.replace("/api/public/newsletter", "");
  expect(JSON.parse((await publicCall("POST", path, "List-Unsubscribe=One-Click")).text).status).toBe("unsubscribed");
  expect((await publicCall("POST", path)).status).toBe(200);
  expect(JSON.parse((await publicCall("GET", path)).text)).toMatchObject({ status: "unsubscribed", communityName: "Demo Community" });
  expect((await subscriber(normalized))?.status).toBe("unsubscribed");
  expect((await publicCall("POST", `/confirm/${token}`)).status).toBe(410);

  const next = await call(s.keys.admin, "POST", "/newsletter/broadcasts", { subject: "Week 2", body: "Again" });
  await call(s.keys.admin, "POST", `/newsletter/broadcasts/${next.json.id}/send`, {});
  await drainBroadcasts(mail.deps);
  expect(mail.to(normalized).filter((m) => m.subject === "Week 2")).toHaveLength(0);
}, 30_000);

describe("public sign-up", () => {
  test("answers the same whether the address is new, pending, confirmed or suppressed", async () => {
    const fresh = unique("fresh");
    const confirmed = unique("confirmed");
    const suppressed = unique("bounced");
    await confirmedViaForm(confirmed).then(({ token }) => publicCall("POST", `/confirm/${token}`));
    await suppressEmail(db, { email: suppressed, reason: "bounce", provider: "ses" });
    const answers = await Promise.all([fresh, fresh, confirmed, suppressed].map((email) => publicCall("POST", "/subscribe", { email, community: slug })));
    expect(new Set(answers.map((a) => `${a.status} ${a.text}`))).toEqual(new Set(['202 {"ok":true}']));
    expect(await subscriber(suppressed)).toBeNull();
  });

  test("a pending address gets one confirmation email however often the form is sent", async () => {
    const email = unique("again");
    const mail = outbox();
    for (let i = 0; i < 3; i++) await publicCall("POST", "/subscribe", { email, community: slug });
    await sendConfirmations(mail.deps);
    await publicCall("POST", "/subscribe", { email, community: slug });
    await sendConfirmations(mail.deps);
    expect(mail.to(email)).toHaveLength(1);
  });

  test("bots filling the hidden field are told ok and nothing is stored", async () => {
    const email = unique("bot");
    const res = await publicCall("POST", "/subscribe", { email, community: slug, website: "http://spam.example" });
    expect(res.status).toBe(202);
    expect(await subscriber(email)).toBeNull();
  });

  test("malformed addresses are refused and one client is rate limited", async () => {
    expect((await publicCall("POST", "/subscribe", { email: "not-an-email", community: slug })).status).toBe(400);
    const ip = `flood-${crypto.randomUUID()}`;
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await publicCall("POST", "/subscribe", { email: unique("flood"), community: slug }, ip)).status);
    expect(statuses.slice(0, 10).every((st) => st === 202)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  test("forged or unknown links are refused", async () => {
    expect((await publicCall("POST", "/confirm/abc.def")).status).toBe(404);
    expect((await publicCall("GET", "/unsubscribe/abc.def")).status).toBe(404);
  });
});

describe("broadcast delivery", () => {
  /** A broadcast in a community of its own whose only subscribers are `emails`. */
  async function broadcastTo(emails: string[]) {
    const c = await seed(db, `nl-b-${crypto.randomUUID().slice(0, 8)}`);
    const admin = (method: string, path: string, body?: unknown) => call(c.keys.admin, method, path, body);
    await admin("PUT", "/newsletter/settings", { postalAddress: "1 Main St", sendRatePerMinute: 10_000 });
    for (const email of emails) await admin("POST", "/newsletter/subscribers", { email, consentAttested: true });
    const b = await admin("POST", "/newsletter/broadcasts", { subject: `Broadcast ${crypto.randomUUID().slice(0, 8)}`, body: "Body" });
    return { id: b.json.id as string, communityId: c.communityId, admin };
  }

  test("a worker that died mid-send never causes a second email, and the rest resume", async () => {
    const emails = [unique("c1"), unique("c2"), unique("c3"), unique("c4")];
    const { id, communityId, admin } = await broadcastTo(emails);
    const mail = outbox();
    await startBroadcast(db, communityId, id);
    // The worker claimed c1, handed it to the provider and died before recording the result.
    const [c1] = await db.select().from(newsletterSubscribers).where(eq(newsletterSubscribers.email, emails[0]!));
    await db
      .update(newsletterBroadcastRecipients)
      .set({ status: "sending", attempts: 1, claimedAt: new Date(Date.now() - STALE_CLAIM_MS - 1000) })
      .where(and(eq(newsletterBroadcastRecipients.broadcastId, id), eq(newsletterBroadcastRecipients.subscriberId, c1!.id)));

    await Promise.all([deliverBroadcasts(mail.deps), deliverBroadcasts(mail.deps)]);
    await drainBroadcasts(mail.deps);
    await drainBroadcasts(mail.deps);
    const subject = (await admin("GET", `/newsletter/broadcasts/${id}`)).json;
    expect(mail.to(emails[0]!)).toHaveLength(0);
    for (const email of emails.slice(1)) expect(mail.sent.filter((m) => m.to === email && m.subject === subject.subject)).toHaveLength(1);
    expect(subject.status).toBe("sent");
    expect(subject.stats).toMatchObject({ recipients: 4, sent: 3, failed: 1, queued: 0 });
  }, 30_000);

  test("a send the provider refused is retried and goes out once", async () => {
    const email = unique("flaky");
    const { id, admin } = await broadcastTo([email]);
    let refusals = 1;
    const mail = outbox((m) => {
      if (m.to === email && refusals-- > 0) throw new EmailSendError("test", "throttled", "slow down");
      return false;
    });
    await admin("POST", `/newsletter/broadcasts/${id}/send`, {});
    await drainBroadcasts(mail.deps);
    expect(mail.to(email)).toHaveLength(0);
    await db.update(newsletterBroadcastRecipients).set({ claimedAt: new Date(Date.now() - 3 * 60_000) }).where(eq(newsletterBroadcastRecipients.broadcastId, id));
    await drainBroadcasts(mail.deps);
    expect(mail.to(email)).toHaveLength(1);
    expect((await admin("GET", `/newsletter/broadcasts/${id}`)).json.stats.sent).toBe(1);
  });

  test("a send that may have reached the provider is not retried", async () => {
    const email = unique("timeout");
    const { id, admin } = await broadcastTo([email]);
    const mail = outbox((m) => m.to === email);
    await admin("POST", `/newsletter/broadcasts/${id}/send`, {});
    await drainBroadcasts(mail.deps);
    expect((await admin("GET", `/newsletter/broadcasts/${id}`)).json).toMatchObject({ status: "sent", stats: { failed: 1, sent: 0, queued: 0 } });
  });

  test("bounces and complaints reported after sending show in the counts", async () => {
    const [bounce, complaint] = [unique("bounce"), unique("complaint")];
    const { id, admin, communityId } = await broadcastTo([bounce, complaint]);
    const mail = outbox();
    await admin("POST", `/newsletter/broadcasts/${id}/send`, {});
    await drainBroadcasts(mail.deps);
    await suppressEmail(db, { email: bounce, reason: "bounce", provider: "ses" });
    await suppressEmail(db, { email: complaint, reason: "complaint", provider: "ses" });
    await deliverBroadcasts(mail.deps);
    expect((await admin("GET", `/newsletter/broadcasts/${id}`)).json.stats).toMatchObject({ sent: 0, bounced: 1, complained: 1 });
    expect((await subscriber(complaint, communityId))?.status).toBe("unsubscribed");
  });

  test("a scheduled broadcast waits for its time; cancelling puts it back to draft", async () => {
    const email = unique("later");
    const { id, admin } = await broadcastTo([email]);
    const mail = outbox();
    const at = new Date(Date.now() + 3_600_000).toISOString();
    expect((await admin("POST", `/newsletter/broadcasts/${id}/send`, { scheduledAt: at })).json).toMatchObject({ status: "scheduled", scheduledAt: at });
    await drainBroadcasts(mail.deps);
    expect(mail.to(email)).toHaveLength(0);
    expect((await admin("POST", `/newsletter/broadcasts/${id}/cancel`)).json.status).toBe("draft");
    await admin("POST", `/newsletter/broadcasts/${id}/send`, { scheduledAt: at });
    await db.update(newsletterBroadcasts).set({ scheduledAt: new Date(Date.now() - 1000) }).where(eq(newsletterBroadcasts.id, id));
    await drainBroadcasts(mail.deps);
    expect(mail.to(email)).toHaveLength(1);
    expect((await admin("GET", `/newsletter/broadcasts/${id}`)).json.status).toBe("sent");
  });

  test("sending needs the footer postal address", async () => {
    const other = await seed(db, `nl-noaddr-${Date.now()}`);
    const b = await call(other.keys.admin, "POST", "/newsletter/broadcasts", { subject: "x", body: "y" });
    expect((await call(other.keys.admin, "POST", `/newsletter/broadcasts/${b.json.id}/send`, {})).status).toBe(400);
  });

  test("members cannot use admin tools", async () => {
    expect((await call(s.keys.member, "GET", "/newsletter/subscribers")).status).toBe(403);
    expect((await call(s.keys.member, "POST", "/newsletter/broadcasts", { subject: "x", body: "y" })).status).toBe(403);
  });
});

describe("audiences and automatic adds", () => {
  test("all, members, buyers and not-buyers of a course", async () => {
    const community = await seed(db, `nl-aud-${Date.now()}`);
    const cid = community.communityId;
    const [space] = await db.insert(schema.spaces).values({ communityId: cid, type: "course", slug: "mba", name: "MBA" }).returning();
    await db.insert(schema.courses).values({ spaceId: space!.id });
    const buyerEmail = unique("buyer");
    const formEmail = unique("form");
    const call2 = (method: string, path: string, body?: unknown) => call(community.keys.admin, method, path, body);
    await call2("POST", "/newsletter/subscribers", { email: formEmail, consentAttested: true });
    await call2("PUT", "/newsletter/subscription");
    const purchase = { communityId: cid, actorId: "", subjectType: "course", subjectId: space!.id, payload: { email: buyerEmail, mode: "payment", orderId: `ord-${crypto.randomUUID()}` } };
    await handle(event("purchase.completed", purchase));
    await call2("POST", "/newsletter/subscribers/import", { csv: `email,name\n${unique("gone")},Gone\nnot-an-address,X`, consentAttested: true });

    const course = { subjectType: "course" as const, subjectId: space!.id };
    const size = (audience: Parameters<typeof audienceSize>[2]) => audienceSize(db, cid, audience);
    expect(await size({ kind: "all" })).toBe(4);
    expect(await size({ kind: "members" })).toBe(1);
    expect(await size({ kind: "buyers", ...course })).toBe(1);
    expect(await size({ kind: "not_buyers", ...course })).toBe(3);
    await handle(event("purchase.refunded", purchase));
    expect(await size({ kind: "buyers", ...course })).toBe(0);
    expect((await call2("POST", "/newsletter/broadcasts", { subject: "x", body: "y", audience: { kind: "buyers", subjectType: "group", subjectId: crypto.randomUUID() } })).status).toBe(404);
  });

  test("joining the community puts the member on the list (through the outbox)", async () => {
    const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `j${Date.now()}`, displayName: "Joiner", email: unique("Joiner") }).returning();
    await admitMember(db, actor!);
    await drainOutboxUntilEmpty(db, composeEventHandlers([newsletter]));
    expect(await subscriber(actor!.email!.toLowerCase())).toMatchObject({ status: "confirmed", source: "member", actorId: actor!.id });
  }, 30_000);

  test("never re-adds an address that unsubscribed or is suppressed; confirms a pending one", async () => {
    const left = unique("left");
    const { token } = await confirmedViaForm(left);
    await publicCall("POST", `/confirm/${token}`);
    await db.update(newsletterSubscribers).set({ status: "unsubscribed" }).where(eq(newsletterSubscribers.email, left));
    const bounced = unique("bounced");
    await suppressEmail(db, { email: bounced, reason: "bounce", provider: "resend" });
    const pending = unique("pending");
    await publicCall("POST", "/subscribe", { email: pending, community: slug });

    for (const email of [left, bounced, pending]) {
      await handle(event("purchase.completed", { subjectType: "group", subjectId: crypto.randomUUID(), payload: { email, mode: "subscription", orderId: `ord-${crypto.randomUUID()}` } }));
    }
    expect((await subscriber(left))?.status).toBe("unsubscribed");
    expect(await subscriber(bounced)).toBeNull();
    expect(await subscriber(pending)).toMatchObject({ status: "confirmed" });
  });

  test("a purchase is recorded once per order however often it is delivered; its full refund drops the buyer from buyers", async () => {
    const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `b${Date.now()}`, displayName: "Buyer", email: unique("buyer2") }).returning();
    const groupId = crypto.randomUUID();
    const purchased = { actorId: actor!.id, subjectType: "group", subjectId: groupId, payload: { orderId: `ord-${crypto.randomUUID()}`, email: actor!.email, mode: "subscription" } };
    await handle(event("purchase.completed", purchased));
    await handle(event("purchase.completed", purchased));
    expect(await subscriber(actor!.email!)).toMatchObject({ status: "confirmed", source: "purchase", actorId: actor!.id });
    const buyers = { kind: "buyers" as const, subjectType: "group" as const, subjectId: groupId };
    expect(await audienceSize(db, s.communityId, buyers)).toBe(1);
    await handle(event("purchase.refunded", purchased));
    expect(await audienceSize(db, s.communityId, buyers)).toBe(0);
  });

  test("a member whose join request is approved is put on the list (through the outbox)", async () => {
    const email = unique("applicant");
    const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `a${Date.now()}`, displayName: "Applicant", email, status: "pending" }).returning();
    const [request] = await db.insert(schema.joinRequests).values({ communityId: s.communityId, actorId: actor!.id }).returning();
    expect((await call(s.keys.admin, "POST", `/join/requests/${request!.id}/review`, { decision: "approve" })).status).toBe(200);
    await drainOutboxUntilEmpty(db, composeEventHandlers([newsletter]));
    expect(await subscriber(email)).toMatchObject({ status: "confirmed", source: "member", actorId: actor!.id });
  }, 30_000);

  test("deleting the account takes the person off the list (the core's actor.deleted, through the outbox)", async () => {
    const email = unique("deleted");
    const userId = crypto.randomUUID();
    await db.insert(schema.users).values({ id: userId, name: "Leaving", email, emailVerified: true });
    const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `d${Date.now()}`, displayName: "Leaving", email, userId }).returning();
    await handle(event("purchase.completed", { actorId: actor!.id, subjectType: "course", subjectId: crypto.randomUUID(), payload: { email, mode: "payment", orderId: `ord-${crypto.randomUUID()}` } }));
    expect(await subscriber(email)).not.toBeNull();
    const ctx = { db, session: { user: { id: userId, email } }, viewer: { id: actor!.id, kind: "human", communityId: s.communityId } } as unknown as Ctx;
    await deleteMyAccount(ctx, { confirmEmail: email });
    await drainOutboxUntilEmpty(db, composeEventHandlers([newsletter]));
    expect(await subscriber(email)).toBeNull();
  }, 30_000);
});

test("members switch the newsletter on and off; an explicit switch brings them back", async () => {
  expect((await call(s.keys.member, "GET", "/newsletter/subscription")).json).toEqual({ subscribed: false });
  await call(s.keys.member, "PUT", "/newsletter/subscription");
  expect((await call(s.keys.member, "GET", "/newsletter/subscription")).json).toEqual({ subscribed: true });
  await call(s.keys.member, "DELETE", "/newsletter/subscription");
  expect((await call(s.keys.member, "GET", "/newsletter/subscription")).json).toEqual({ subscribed: false });
  await call(s.keys.member, "PUT", "/newsletter/subscription");
  expect((await call(s.keys.member, "GET", "/newsletter/subscription")).json).toEqual({ subscribed: true });
});

test("admin CSV export lists subscribers with their consent record", async () => {
  const res = await call(s.keys.admin, "GET", "/newsletter/subscribers/export");
  const [header, ...rows] = res.json.csv.trim().split("\n");
  expect(header).toBe("email,status,source,created_at,confirmed_at,confirm_ip,requested_at,request_ip,unsubscribed_at");
  expect(rows.length).toBeGreaterThan(0);
});

test("module procedures are MCP tools", async () => {
  const res = await app.fetch(
    new Request("http://test/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${s.keys.admin}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
  );
  const names = ((await res.json()) as any).result.tools.map((t: any) => t.name);
  for (const name of ["newsletter_subscribe", "newsletter_unsubscribe", "newsletter_subscriberCounts", "newsletter_listSubscribers", "newsletter_createBroadcast", "newsletter_sendBroadcast"]) {
    expect(names).toContain(name);
  }
});

test("agent keys need the module's scopes", async () => {
  expect((await call(s.keys.agent, "PUT", "/newsletter/subscription")).status).toBe(403);
});

describe("consent survives races and retries", () => {
  async function member(email = unique("m")) {
    const userId = crypto.randomUUID();
    await db.insert(schema.users).values({ id: userId, name: "M", email, emailVerified: true });
    const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `m${crypto.randomUUID().slice(0, 8)}`, displayName: "M", email, userId }).returning();
    return { actor: actor!, email, userId };
  }

  test("a sign-up for an unsubscribed address keeps the opt-out until the new link is clicked; older links stay dead", async () => {
    const email = unique("optout");
    const { token: oldToken } = await confirmedViaForm(email);
    await publicCall("POST", `/confirm/${oldToken}`);
    const row = (await subscriber(email))!;
    await publicCall("POST", `/unsubscribe/${unsubscribeToken(secret, row.id)}`);

    const mail = outbox();
    expect(await publicCall("POST", "/subscribe", { email, community: slug })).toMatchObject({ status: 202, text: '{"ok":true}' });
    expect((await subscriber(email))?.status).toBe("unsubscribed");
    await handle(event("purchase.completed", { subjectType: "group", subjectId: crypto.randomUUID(), payload: { email, mode: "payment", orderId: `ord-${crypto.randomUUID()}` } }));
    expect((await subscriber(email))?.status).toBe("unsubscribed");

    await db.update(newsletterSubscribers).set({ requestedAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(newsletterSubscribers.id, row.id));
    await deliverBroadcasts(mail.deps);
    expect((await subscriber(email))?.status).toBe("unsubscribed");

    await db.update(newsletterSubscribers).set({ requestedAt: new Date() }).where(eq(newsletterSubscribers.id, row.id));
    expect((await publicCall("POST", `/confirm/${oldToken}`)).status).toBe(410);
    expect((await subscriber(email))?.status).toBe("unsubscribed");

    await sendConfirmations(mail.deps);
    const fresh = mail.to(email).at(-1)!.text.match(/\/subscribe\/confirm\/(\S+)/)![1]!;
    expect(JSON.parse((await publicCall("GET", `/confirm/${fresh}`)).text).status).toBe("pending");
    expect((await publicCall("POST", `/confirm/${fresh}`)).status).toBe(200);
    expect((await subscriber(email))?.status).toBe("confirmed");
  }, 30_000);

  test("an admin removing a subscriber keeps the row and the opt-out, so a join or purchase does not add them back", async () => {
    const email = unique("admin-remove");
    const { token } = await confirmedViaForm(email);
    await publicCall("POST", `/confirm/${token}`);
    const row = await subscriber(email);
    expect(row).toMatchObject({ status: "confirmed" });

    expect((await call(s.keys.admin, "DELETE", `/newsletter/subscribers/${row!.id}`)).json).toEqual({ ok: true });
    const after = await subscriber(email);
    expect(after).toMatchObject({ id: row!.id, status: "unsubscribed" });
    expect(after?.unsubscribedAt).toBeInstanceOf(Date);

    // Already unsubscribed: removing again is idempotent, and an unknown id is still not found.
    expect((await call(s.keys.admin, "DELETE", `/newsletter/subscribers/${row!.id}`)).json).toEqual({ ok: true });
    expect((await call(s.keys.admin, "DELETE", `/newsletter/subscribers/${crypto.randomUUID()}`)).status).toBe(404);

    // The row that is left behind is the opt-out: neither an automatic add nor an import brings the address back.
    await handle(event("purchase.completed", { subjectType: "group", subjectId: crypto.randomUUID(), payload: { email, mode: "payment", orderId: `ord-${crypto.randomUUID()}` } }));
    expect((await subscriber(email))?.status).toBe("unsubscribed");
    expect((await call(s.keys.admin, "POST", "/newsletter/subscribers/import", { csv: email, consentAttested: true })).json.skipped).toBe(1);
    expect((await subscriber(email))?.status).toBe("unsubscribed");

    const joined = await member(email);
    await handle(event("member.joined", { actorId: joined.actor.id }));
    expect((await subscriber(email))?.status).toBe("unsubscribed");
  });

  test("a member who switched the newsletter off before any row existed is not added by joining, an import or an admin", async () => {
    const { actor, email } = await member();
    await setMemberSubscription(db, s.communityId, actor.id, false);
    await handle(event("member.joined", { actorId: actor.id }));
    expect((await subscriber(email))?.status).toBe("unsubscribed");
    expect((await call(s.keys.admin, "POST", "/newsletter/subscribers", { email, consentAttested: true })).json.result).toBe("skipped");
    await call(s.keys.admin, "POST", "/newsletter/subscribers/import", { csv: email, consentAttested: true });
    expect((await subscriber(email))?.status).toBe("unsubscribed");
  });

  test("a purchase event delivered after the buyer deleted their account adds nothing", async () => {
    const { actor, email, userId } = await member(unique("gone"));
    const ctx = { db, session: { user: { id: userId, email } }, viewer: { id: actor.id, kind: "human", communityId: s.communityId } } as unknown as Ctx;
    await deleteMyAccount(ctx, { confirmEmail: email });
    await drainOutboxUntilEmpty(db, composeEventHandlers([newsletter]));
    const orderId = `ord-${crypto.randomUUID()}`;
    await handle(event("purchase.completed", { actorId: actor.id, subjectType: "course", subjectId: crypto.randomUUID(), payload: { email, mode: "payment", orderId } }));
    expect(await subscriber(email)).toBeNull();
    expect(await db.select().from(newsletterPurchases).where(eq(newsletterPurchases.orderId, orderId))).toHaveLength(0);
  }, 30_000);

  test("a refund heard before its purchase keeps the buyer out of buyers", async () => {
    const groupId = crypto.randomUUID();
    const order = { subjectType: "group", subjectId: groupId, payload: { orderId: `ord-${crypto.randomUUID()}`, email: unique("early"), mode: "payment" } };
    await handle(event("purchase.refunded", order));
    await handle(event("purchase.completed", order));
    expect(await audienceSize(db, s.communityId, { kind: "buyers", subjectType: "group", subjectId: groupId })).toBe(0);
  });

  async function broadcastTo(emails: string[], rate = 10_000) {
    const c = await seed(db, `nl-r-${crypto.randomUUID().slice(0, 8)}`);
    const admin = (method: string, path: string, body?: unknown) => call(c.keys.admin, method, path, body);
    await admin("PUT", "/newsletter/settings", { postalAddress: "1 Main St", sendRatePerMinute: rate });
    for (const email of emails) await admin("POST", "/newsletter/subscribers", { email, consentAttested: true });
    const b = await admin("POST", "/newsletter/broadcasts", { subject: `R ${crypto.randomUUID().slice(0, 8)}`, body: "Body" });
    return { id: b.json.id as string, communityId: c.communityId, admin };
  }

  test("someone who unsubscribes while an earlier send of the same batch is in flight gets nothing", async () => {
    const emails = [unique("first"), unique("second")];
    const { id, communityId } = await broadcastTo(emails);
    let unsubscribedOther = false;
    const mail = outbox(async (m) => {
      if (!unsubscribedOther) {
        unsubscribedOther = true;
        const other = emails.find((e) => e !== m.to)!;
        await db.update(newsletterSubscribers).set({ status: "unsubscribed" }).where(and(eq(newsletterSubscribers.communityId, communityId), eq(newsletterSubscribers.email, other)));
      }
      return false;
    });
    await startBroadcast(db, communityId, id);
    await drainBroadcasts(mail.deps);
    expect(mail.sent.filter((m) => emails.includes(m.to))).toHaveLength(1);
  });

  test("every message of a started broadcast carries the postal address, even if it is cleared mid-send", async () => {
    const email = unique("footer");
    const { id, communityId } = await broadcastTo([email]);
    await startBroadcast(db, communityId, id);
    await db.update(newsletterSettings).set({ postalAddress: "" }).where(eq(newsletterSettings.communityId, communityId));
    const mail = outbox();
    await drainBroadcasts(mail.deps);
    expect(mail.to(email)[0]!.text).toContain("1 Main St");
  });

  test("a throttled send backs off and still counts against the rate, instead of burning its attempts in seconds", async () => {
    const email = unique("throttled");
    const { id, communityId } = await broadcastTo([email]);
    const mail = outbox(() => {
      throw new EmailSendError("test", "throttled", "slow down");
    });
    await startBroadcast(db, communityId, id);
    for (let i = 0; i < 10; i++) await deliverBroadcasts(mail.deps);
    const [row] = await db.select().from(newsletterBroadcastRecipients).where(eq(newsletterBroadcastRecipients.broadcastId, id));
    expect(row).toMatchObject({ status: "queued", attempts: 1 });
    expect(row!.claimedAt).toBeInstanceOf(Date);
  });

  test("confirmation emails: a refused one backs off without blocking others; one that may have gone out is not sent again", async () => {
    const [refused, other, timedOut] = [unique("refused"), unique("other"), unique("timedout")];
    let timedOutTries = 0;
    const mail = outbox((m) => {
      if (m.to === refused) throw new EmailSendError("test", "throttled", "slow down");
      if (m.to === timedOut) timedOutTries++;
      return m.to === timedOut;
    });
    await publicCall("POST", "/subscribe", { email: refused, community: slug });
    await sendConfirmations(mail.deps).catch(() => {});
    await publicCall("POST", "/subscribe", { email: other, community: slug });
    await publicCall("POST", "/subscribe", { email: timedOut, community: slug });
    await db.update(newsletterSubscribers).set({ confirmationRequestedAt: new Date(Date.now() - 50 * 60_000) }).where(eq(newsletterSubscribers.email, refused));
    for (let i = 0; i < 3; i++) await sendConfirmations(mail.deps, 1).catch(() => {});
    expect(mail.to(other)).toHaveLength(1);
    for (let i = 0; i < 3; i++) await sendConfirmations(mail.deps).catch(() => {});
    expect(timedOutTries).toBe(1);
    expect(mail.to(refused)).toHaveLength(0);
    await db.update(newsletterSubscribers).set({ confirmationRetryAt: new Date(Date.now() - 1000) }).where(eq(newsletterSubscribers.email, refused));
    await sendConfirmations(mail.deps).catch(() => {});
    expect((await subscriber(refused))?.confirmationAttempts).toBe(2);
  });

  test("a scheduled time in the past or the next 30 seconds is refused, not sent at once", async () => {
    const email = unique("past");
    const { id, admin } = await broadcastTo([email]);
    for (const at of [new Date(Date.now() - 60_000), new Date(Date.now() + 10_000)]) {
      expect((await admin("POST", `/newsletter/broadcasts/${id}/send`, { scheduledAt: at.toISOString() })).status).toBe(400);
    }
    expect((await admin("GET", `/newsletter/broadcasts/${id}`)).json.status).toBe("draft");
  });

  test("the sign-up limit holds under a burst of concurrent requests", async () => {
    const ip = `burst-${crypto.randomUUID()}`;
    const answers = await Promise.all(Array.from({ length: 20 }, () => publicCall("POST", "/subscribe", { email: unique("burst"), community: slug }, ip)));
    expect(answers.filter((a) => a.status === 202)).toHaveLength(10);
  });

  test("links with broken percent-encoding are not found, not a server error", async () => {
    expect((await publicCall("GET", "/confirm/%ZZ")).status).toBe(404);
    expect((await publicCall("POST", "/unsubscribe/%E0%A4%A")).status).toBe(404);
  });
});

test("an admin erases a subscriber: row and history gone, automatic additions skip it, a confirmed public sign-up brings it back", async () => {
  const email = unique("erase");
  const mail = outbox();
  const [member] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `erase${Date.now()}`, displayName: "Erase", email }).returning();
  await db.insert(newsletterSubscribers).values({ communityId: s.communityId, email, actorId: member!.id, status: "confirmed", source: "member", confirmedAt: new Date() });
  const row = (await subscriber(email))!;
  const [broadcast] = await db.insert(newsletterBroadcasts).values({ communityId: s.communityId, subject: "x", body: "x", audience: { kind: "all" }, status: "sent" }).returning();
  await db.insert(newsletterBroadcastRecipients).values({ broadcastId: broadcast!.id, subscriberId: row.id, email, status: "sent" });

  expect((await call(s.keys.member, "POST", `/newsletter/subscribers/${row.id}/erase`)).status).toBe(403);
  expect((await call(s.keys.admin, "POST", `/newsletter/subscribers/${row.id}/erase`)).json).toEqual({ ok: true });
  expect((await call(s.keys.admin, "POST", `/newsletter/subscribers/${row.id}/erase`)).status).toBe(404);
  expect(await subscriber(email)).toBeNull();
  expect(await db.select().from(newsletterBroadcastRecipients).where(eq(newsletterBroadcastRecipients.broadcastId, broadcast!.id))).toHaveLength(0);
  const print = new Bun.CryptoHasher("sha256").update(`${s.communityId}${email}`).digest("hex");
  expect(await db.select().from(newsletterErased).where(eq(newsletterErased.fingerprint, print))).toHaveLength(1);

  expect((await call(s.keys.admin, "POST", "/newsletter/subscribers", { email, consentAttested: true })).json.result).toBe("skipped");
  expect((await call(s.keys.admin, "POST", "/newsletter/subscribers/import", { csv: email, consentAttested: true })).json).toMatchObject({ added: 0, skipped: 1 });
  await handle(event("member.joined", { actorId: member!.id }));
  await handle(event("purchase.completed", { actorId: member!.id, subjectType: "course", subjectId: crypto.randomUUID(), payload: { orderId: `o-${crypto.randomUUID()}`, email } }));
  expect(await subscriber(email)).toBeNull();

  const { token } = await confirmedViaForm(email, mail);
  expect((await subscriber(email))?.status).toBe("pending");
  expect((await publicCall("POST", `/confirm/${token}`)).status).toBe(200);
  expect((await subscriber(email))?.status).toBe("confirmed");
  expect((await call(s.keys.admin, "POST", "/newsletter/subscribers", { email, consentAttested: true })).json.result).toBe("already_subscribed");
});
