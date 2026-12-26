import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { and, eq, like, sql } from "drizzle-orm";
import Stripe from "stripe";
import { createAuth } from "@terminus/auth";
import { createApp } from "@terminus/api/app";
import { composeEventHandlers } from "@terminus/api/modules";
import { deleteMyAccount, drainOutboxUntilEmpty, issueApiKey, purchaseEventHandlers, type Ctx, type DomainEvent } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { subscriptionEntitled } from "./access";
import { sweepSubscriptions } from "./groups";
import { createCommerceStripeModule } from "./index";
import { envPrefixFor, setConfig } from "./service";
import { commerceStripeCheckoutAttempts, commerceStripeCustomers, commerceStripeOrders, commerceStripePlans, commerceStripeSubscriptions } from "./schema";
import type { CheckoutSessionSnapshot, CommerceStripeClient, PriceSnapshot, SubscriptionFacts } from "./stripe";

/** A made-up key in live mode, assembled here so the source holds nothing shaped like a real one. */
const fakeLiveKey = (label: string) => `rk_live_${label}`;

// Groups (access groups) sold free / by subscription / once, and course subscriptions. Needs a migrated Postgres (core +
// this module). Stripe is an in-memory mock; webhooks are signed locally with Stripe's test header helper.
setDefaultTimeout(60_000);
const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const communityIds: string[] = [];
const signingSecret = "whsec_local_groups_test_only";
const envName = `STRIPE_GROUPS_TEST_WEBHOOK_${crypto.randomUUID().replaceAll("-", "_").toUpperCase()}`;
process.env[envName] = signingSecret;
const WEB = "http://web.test";
const ORIGIN = "http://api.test";
const DAY = 86_400;

afterAll(async () => {
  for (const id of communityIds) {
    await db.delete(commerceStripeOrders).where(eq(commerceStripeOrders.communityId, id));
    await db.delete(commerceStripeCheckoutAttempts).where(like(commerceStripeCheckoutAttempts.key, `${id}:%`));
    await db.delete(schema.communities).where(eq(schema.communities.id, id));
  }
  delete process.env[envName];
  await db.$client.end();
});

/** An in-memory Stripe with recurring prices, subscriptions and the Customer Portal; every call is recorded. */
function mockStripe() {
  const calls: { method: string; input: unknown }[] = [];
  const sessions = new Map<string, CheckoutSessionSnapshot & { priceId: string }>();
  const prices = new Map<string, PriceSnapshot>();
  const subscriptions = new Map<string, SubscriptionFacts>();
  /** Errors `retrieveSubscription` throws, one per call, keyed by subscription id (for retry tests). */
  const failSubscriptionReads = new Map<string, string[]>();
  /** Subscriptions Stripe answers "resource_missing" for (deleted, or made with the other mode's key). */
  const gone = new Set<string>();
  /** Runs during a `retrieveSubscription` call (before it returns), to interleave another write with that read. */
  let onRetrieveSubscription: ((id: string) => Promise<void> | void) | null = null;
  let n = 0;
  const client: CommerceStripeClient = {
    async retrieveAccount() {
      return { id: "acct_test", name: "Test" };
    },
    async createProduct(input) {
      calls.push({ method: "createProduct", input });
      return { id: `prod_${++n}` };
    },
    async updateProduct(id, input) {
      calls.push({ method: "updateProduct", input: { id, ...input } });
    },
    async createCustomer(input) {
      calls.push({ method: "createCustomer", input });
      return { id: `cus_new_${++n}` };
    },
    async createPrice(input) {
      calls.push({ method: "createPrice", input });
      const id = `price_g_${++n}`;
      prices.set(id, { id, productId: input.productId, unitAmount: input.unitAmount, currency: input.currency, active: true, type: input.recurring ? "recurring" : "one_time", recurringInterval: input.recurring?.interval ?? null, recurringIntervalCount: input.recurring ? 1 : null });
      return { id };
    },
    async archivePrice(id) {
      calls.push({ method: "archivePrice", input: id });
      const p = prices.get(id);
      if (p) p.active = false;
    },
    async activatePrice(id) {
      calls.push({ method: "activatePrice", input: id });
      const p = prices.get(id);
      if (p) p.active = true;
    },
    async retrievePrice(id) {
      const p = prices.get(id);
      if (!p) throw new Error("No such price");
      return p;
    },
    async retrievePaymentCharge() {
      return { amount: 0, amountRefunded: 0, refunded: false, disputed: false, receiptUrl: null };
    },
    async createCheckoutSession(input) {
      calls.push({ method: "createCheckoutSession", input });
      const id = `cs_test_${crypto.randomUUID().replaceAll("-", "")}`;
      const price = prices.get(input.priceId);
      const url = `https://checkout.stripe.test/c/pay/${id}`;
      sessions.set(id, {
        id,
        priceId: input.priceId,
        mode: input.mode ?? "payment",
        paymentStatus: "unpaid",
        status: "open",
        paymentIntentId: null,
        subscriptionId: null,
        customerId: input.customerId ?? null,
        clientReferenceId: input.clientReferenceId ?? null,
        email: input.customerEmail ?? null,
        name: null,
        amountTotal: price?.unitAmount ?? 0,
        currency: price?.currency ?? "usd",
        metadata: input.metadata,
        url,
        livemode: false,
        created: Math.floor(Date.now() / 1000),
      });
      return { id, url };
    },
    async retrieveCheckoutSession(id) {
      return sessions.get(id)!;
    },
    async *listCheckoutSessions(input) {
      for (const s of sessions.values()) {
        if (input.paymentIntent && s.paymentIntentId !== input.paymentIntent) continue;
        yield s;
      }
    },
    async retrieveSubscription(id) {
      calls.push({ method: "retrieveSubscription", input: id });
      const fail = failSubscriptionReads.get(id);
      if (fail?.length) throw new Error(fail.shift()!);
      if (gone.has(id)) return null;
      const s = subscriptions.get(id);
      if (!s) throw new Error("No such subscription");
      const hook = onRetrieveSubscription;
      if (hook) {
        onRetrieveSubscription = null;
        await hook(id);
      }
      return structuredClone(s);
    },
    async *listSubscriptions() {
      for (const s of subscriptions.values()) yield structuredClone(s);
    },
    async createBillingPortalSession(input) {
      calls.push({ method: "createBillingPortalSession", input });
      return { url: `https://billing.stripe.test/p/session/${input.customerId}` };
    },
    async cancelSubscription(id) {
      calls.push({ method: "cancelSubscription", input: id });
      if (gone.has(id)) return null;
      const s = subscriptions.get(id);
      if (!s) throw new Error("No such subscription");
      Object.assign(s, { status: "canceled", canceledAt: Math.floor(Date.now() / 1000), cancelAtPeriodEnd: false });
      return structuredClone(s);
    },
  };
  /** What Stripe holds after the buyer paid: a one-time payment, or a subscription (and its customer) for subscription sessions. */
  const pay = (id: string, email: string) => {
    const s = sessions.get(id)!;
    if (s.mode === "subscription") {
      const subId = `sub_${++n}`;
      const customerId = s.customerId ?? `cus_${n}`;
      subscriptions.set(subId, { id: subId, customerId, email, status: "active", priceIds: [s.priceId], currentPeriodEnd: Math.floor(Date.now() / 1000) + 30 * DAY, cancelAtPeriodEnd: false, canceledAt: null, livemode: false, metadata: s.metadata });
      Object.assign(s, { paymentStatus: "paid", status: "complete", subscriptionId: subId, customerId, email });
    } else {
      Object.assign(s, { paymentStatus: "paid", status: "complete", paymentIntentId: `pi_${id.slice(8, 30)}`, email });
    }
    return s;
  };
  const setReadHook = (hook: ((id: string) => Promise<void> | void) | null) => {
    onRetrieveSubscription = hook;
  };
  return { client, calls, sessions, prices, subscriptions, failSubscriptionReads, gone, setReadHook, pay };
}

async function fixture() {
  const slug = `groups-${crypto.randomUUID()}`;
  const [community] = await db.insert(schema.communities).values({ slug, name: "Groups test" }).returning();
  const communityId = community!.id;
  communityIds.push(communityId);
  const [admin, member, other] = await db
    .insert(schema.actors)
    .values([
      { communityId, kind: "human", role: "admin", handle: "admin", displayName: "Admin", email: `admin-${slug}@example.test` },
      { communityId, kind: "human", handle: "member", displayName: "Member", email: `member-${slug}@example.test` },
      { communityId, kind: "human", handle: "other", displayName: "Other", email: `other-${slug}@example.test` },
    ])
    .returning();
  const keys = {
    admin: await issueApiKey(db, { actorId: admin!.id, name: "admin", scopes: { actions: ["*"] } }),
    member: await issueApiKey(db, { actorId: member!.id, name: "member", scopes: { actions: ["*"] } }),
    other: await issueApiKey(db, { actorId: other!.id, name: "other", scopes: { actions: ["*"] } }),
    readOnly: await issueApiKey(db, { actorId: admin!.id, name: "read", scopes: { actions: ["commerce-stripe.read"] } }),
  };
  await setConfig(db, communityId, { stripeKeyEnv: "STRIPE_GROUPS_TEST_UNUSED_KEY", webhookSecretEnv: envName, currency: "eur", pastDueGraceDays: 3 }, slug);
  const stripe = mockStripe();
  const auth = createAuth({ db, baseURL: ORIGIN, secret: "groups-test-secret-groups-test-secret", trustedOrigins: [ORIGIN, WEB], communitySlug: slug });
  const app = createApp(db, [createCommerceStripeModule(stripe.client)], { auth, webUrl: WEB, corsOrigins: [WEB], communitySlug: slug });
  const call = async (key: string, method: string, path: string, body?: unknown) => {
    const res = await app.fetch(new Request(`${ORIGIN}/api/v1${path}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: res.status, json: (await res.json()) as any };
  };
  const send = async (event: unknown) => {
    const payload = JSON.stringify(event);
    const signature = await Stripe.webhooks.generateTestHeaderStringAsync({ payload, secret: signingSecret });
    const res = await app.fetch(new Request(`${ORIGIN}/api/webhooks/commerce-stripe/${communityId}`, { method: "POST", headers: { "stripe-signature": signature }, body: payload }));
    return { status: res.status, json: (await res.json()) as any };
  };
  const pub = async (method: string, path: string, body?: unknown) => {
    const res = await app.fetch(new Request(`${ORIGIN}/api/public${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: res.status, json: (await res.json()) as any };
  };
  // A private space sold through an access group, plus a secret one in the same group.
  const space = await call(keys.admin, "POST", "/spaces", { name: "Members lounge", visibility: "private" });
  const secret = await call(keys.admin, "POST", "/spaces", { name: "Back room", visibility: "secret" });
  const group = await call(keys.admin, "POST", "/access-groups", { name: "Inner circle", description: "The paid tier", spaceIds: [space.json.id, secret.json.id] });
  expect(group.status).toBe(200);
  return { communityId, slug, app, call, send, pub, stripe, keys, admin: admin!, member: member!, other: other!, spaceId: space.json.id as string, secretSpaceId: secret.json.id as string, groupId: group.json.id as string };
}

type F = Awaited<ReturnType<typeof fixture>>;

/** A call as another actor, with a key minted on the spot (the routes take the caller's own id and email). */
async function apiCall(f: F, actor: { id: string }, method: string, path: string, body?: unknown) {
  const key = await issueApiKey(db, { actorId: actor.id, name: "on-demand", scopes: { actions: ["*"] } });
  return f.call(key, method, path, body);
}

let eventSeq = 0;
const evt = (type: string, object: unknown) => ({ id: `evt_${crypto.randomUUID().replaceAll("-", "")}`, object: "event", type, created: Math.floor(Date.now() / 1000) + eventSeq++, livemode: false, data: { object } });
const completed = (s: CheckoutSessionSnapshot) =>
  evt("checkout.session.completed", {
    id: s.id,
    object: "checkout.session",
    mode: s.mode,
    payment_status: s.paymentStatus,
    status: s.status,
    payment_intent: s.paymentIntentId,
    subscription: s.subscriptionId ?? null,
    customer: s.customerId ?? null,
    client_reference_id: s.clientReferenceId,
    customer_details: { email: s.email, name: s.name },
    amount_total: s.amountTotal,
    total_details: { amount_discount: 0 },
    currency: s.currency,
    metadata: s.metadata,
    livemode: false,
    created: s.created,
  });
const subEvent = (f: F, type: string, id: string) => evt(type, { id, object: "subscription", metadata: {}, items: { data: [{ price: { id: f.stripe.subscriptions.get(id)?.priceIds[0] ?? "price_unknown" } }] } });
const invoiceEvent = (type: string, subscriptionId: string) => evt(type, { id: `in_${crypto.randomUUID().slice(0, 8)}`, object: "invoice", parent: { subscription_details: { subscription: subscriptionId } } });

async function outbox(f: F, type: string) {
  return db.select().from(schema.outboxEvents).where(and(eq(schema.outboxEvents.type, type), sql`${schema.outboxEvents.payload}->>'communityId' = ${f.communityId}`));
}
async function notices(recipientId: string, type: string) {
  return db.select().from(schema.notifications).where(and(eq(schema.notifications.recipientId, recipientId), eq(schema.notifications.type, type)));
}
/** Runs the worker's purchase mail handlers on one outbox row; returns the emails they sent. */
async function mailFor(row: { id: string; type: string; payload: unknown; createdAt: Date }) {
  const sent: { to: string; subject: string; text: string; unsubscribeUrl?: string }[] = [];
  const { subjectType, subjectId, actorId, communityId, ...payload } = row.payload as Record<string, string>;
  const event: DomainEvent = { id: row.id, type: row.type, communityId: communityId!, actorId: actorId!, subjectType: subjectType!, subjectId: subjectId!, payload, createdAt: row.createdAt };
  for (const handler of purchaseEventHandlers({ webUrl: WEB, sendEmail: async (m) => void sent.push(m) })[row.type] ?? []) await handler(event, { db });
  return sent;
}

async function membership(f: F, actorId: string) {
  const [row] = await db.select().from(schema.accessGroupMembers).where(and(eq(schema.accessGroupMembers.accessGroupId, f.groupId), eq(schema.accessGroupMembers.actorId, actorId)));
  return row ?? null;
}
async function inSpace(f: F, actorId: string) {
  const [row] = await db.select().from(schema.spaceMembers).where(and(eq(schema.spaceMembers.spaceId, f.spaceId), eq(schema.spaceMembers.actorId, actorId)));
  return !!row;
}
const listing = (f: F, mode: "free" | "subscription" | "one_time", extra: Record<string, unknown> = {}) =>
  f.call(f.keys.admin, "PUT", `/commerce-stripe/groups/${f.groupId}`, { mode, slug: `inner-${f.slug.slice(-8)}`, publicSalesPage: true, subtitle: "Weekly calls", highlights: ["Calls", "Archive"], ...extra });

/** A member subscribes through checkout; the webhook for the session arrives; returns the subscription id. */
async function subscribe(f: F, key: string, email: string, planId: string, opts: { subscriptionEventFirst?: boolean } = {}) {
  const checkout = await f.call(key, "POST", "/commerce-stripe/checkout", { accessGroupId: f.groupId, planId });
  expect(checkout.status).toBe(200);
  const session = [...f.stripe.sessions.values()].find((s) => s.metadata.order_id === checkout.json.orderId)!;
  f.stripe.pay(session.id, email);
  if (opts.subscriptionEventFirst) await f.send(subEvent(f, "customer.subscription.created", session.subscriptionId!));
  expect((await f.send(completed(session))).status).toBe(200);
  return session.subscriptionId!;
}

/** Signs a guest up through the public checkout for a group plan; the webhook completes it. */
async function guestCheckout(f: F, planId: string, email: string) {
  const page = await f.pub("GET", `/commerce-stripe/groups/inner-${f.slug.slice(-8)}`);
  const started = await f.pub("POST", "/commerce-stripe/checkout", { groupSlug: page.json.slug, planId, email });
  expect(started.status).toBe(200);
  const session = [...f.stripe.sessions.values()].find((s) => s.metadata.order_id === started.json.orderId)!;
  f.stripe.pay(session.id, email);
  const done = await f.send(completed(session));
  expect(done.status).toBe(200);
  const [order] = await db.select().from(commerceStripeOrders).where(eq(commerceStripeOrders.checkoutSessionId, session.id));
  return { session, order: order! };
}

test("admin pricing: listing, monthly and yearly plans in the deployment currency, idempotent, archiving, re-listing and adopting a Price", async () => {
  const f = await fixture();
  // Members and read-only keys cannot change selling; MCP/REST share these checks.
  expect((await listing(f, "subscription")).status).toBe(200);
  expect((await f.call(f.keys.member, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 900 })).status).toBe(403);
  expect((await f.call(f.keys.readOnly, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 900 })).status).toBe(403);
  expect((await f.call(f.keys.member, "GET", "/commerce-stripe/groups")).status).toBe(403);

  const month = await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 900 });
  expect(month.status).toBe(200);
  expect(month.json).toMatchObject({ interval: "month", amount: 900, currency: "eur", active: true, adopted: false, subscribers: 0 });
  const createPrice = f.stripe.calls.filter((c) => c.method === "createPrice");
  expect(createPrice.at(-1)!.input).toMatchObject({ unitAmount: 900, currency: "eur", recurring: { interval: "month" } });
  expect((createPrice.at(-1)!.input as any).idempotencyKey).toContain(f.groupId);
  expect(f.stripe.calls.filter((c) => c.method === "createProduct").length).toBe(1);

  // The same amount again: no new Stripe Price.
  const again = await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 900 });
  expect(again.json.id).toBe(month.json.id);
  expect(f.stripe.calls.filter((c) => c.method === "createPrice").length).toBe(1);

  const year = await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "year", amount: 9000 });
  expect(year.json).toMatchObject({ interval: "year", amount: 9000 });
  expect(f.stripe.calls.filter((c) => c.method === "createProduct").length).toBe(1); // one Product per group

  // A new amount archives the old plan; going back re-lists it instead of creating a third Price.
  const raised = await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 1200 });
  expect(raised.json.id).not.toBe(month.json.id);
  expect(f.stripe.calls.some((c) => c.method === "archivePrice" && c.input === month.json.stripePriceId)).toBe(true);
  const back = await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 900 });
  expect(back.json.id).toBe(month.json.id);
  expect(back.json.active).toBe(true);
  expect(f.stripe.calls.filter((c) => c.method === "createPrice").length).toBe(3);

  // Adopting an existing Price: recurring ones only for month/year.
  f.stripe.prices.set("price_dashboard_yearly", { id: "price_dashboard_yearly", productId: "prod_dash", unitAmount: 8000, currency: "eur", active: true, type: "recurring", recurringInterval: "year", recurringIntervalCount: 1 });
  f.stripe.prices.set("price_dashboard_once", { id: "price_dashboard_once", productId: "prod_dash", unitAmount: 8000, currency: "eur", active: true, type: "one_time" });
  const bad = await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "year", priceId: "price_dashboard_once" });
  expect(bad.status).toBe(400);
  expect(bad.json.data.reason).toBe("PLAN_INTERVAL_MISMATCH");
  const adopted = await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "year", priceId: "price_dashboard_yearly" });
  expect(adopted.json).toMatchObject({ adopted: true, amount: 8000, stripePriceId: "price_dashboard_yearly" });

  const groups = await f.call(f.keys.admin, "GET", "/commerce-stripe/groups");
  const g = groups.json.items.find((x: any) => x.accessGroupId === f.groupId);
  expect(g.listing).toMatchObject({ mode: "subscription", publicSalesPage: true });
  expect(g.openSpaceCount).toBe(0);
  expect(g.plans.filter((p: any) => p.active).map((p: any) => [p.interval, p.amount])).toEqual([["month", 900], ["year", 8000]]);

  // The slug is unique within the community.
  const other = await f.call(f.keys.admin, "POST", "/access-groups", { name: "Other" });
  const taken = await f.call(f.keys.admin, "PUT", `/commerce-stripe/groups/${other.json.id}`, { mode: "free", slug: g.listing.slug });
  expect(taken.status).toBe(409);
  expect(taken.json.data.reason).toBe("GROUP_SLUG_TAKEN");
});

test("free groups: members join and leave themselves; paid checkout is refused; the lock screen offers the group, never a secret space", async () => {
  const f = await fixture();
  expect((await listing(f, "free")).status).toBe(200);
  expect(await inSpace(f, f.member.id)).toBe(false);
  const offers = await f.call(f.keys.member, "GET", `/commerce-stripe/spaces/${f.spaceId}/offers`);
  expect(offers.json.items.map((g: any) => [g.accessGroupId, g.mode, g.access.member])).toEqual([[f.groupId, "free", false]]);
  // Its spaces as listed to members leave out the secret one.
  expect(offers.json.items[0].spaces.map((s: any) => s.id)).toEqual([f.spaceId]);
  expect((await f.call(f.keys.member, "GET", `/commerce-stripe/spaces/${f.secretSpaceId}/offers`)).status).toBe(404);

  const bought = await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { accessGroupId: f.groupId });
  expect(bought.status).toBe(400);
  expect(bought.json.data.reason).toBe("GROUP_NOT_FOR_SALE");

  const joined = await f.call(f.keys.member, "POST", `/commerce-stripe/groups/${f.groupId}/join`);
  expect(joined.status).toBe(200);
  expect(joined.json.access).toEqual({ member: true, source: "self", subscription: null });
  expect((await membership(f, f.member.id))?.source).toBe("self");
  expect(await inSpace(f, f.member.id)).toBe(true);
  // Their Access history shows it.
  const audit = await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.communityId, f.communityId), eq(schema.auditLog.action, "accessGroups.addMember"), eq(schema.auditLog.actorId, f.member.id)));
  expect(audit.length).toBe(1);

  const left = await f.call(f.keys.member, "POST", `/commerce-stripe/groups/${f.groupId}/leave`);
  expect(left.json.access.member).toBe(false);
  expect(await inSpace(f, f.member.id)).toBe(false);

  // A paid group cannot be joined for free.
  await listing(f, "subscription");
  const refused = await f.call(f.keys.member, "POST", `/commerce-stripe/groups/${f.groupId}/join`);
  expect(refused.status).toBe(400);
  expect(refused.json.data.reason).toBe("GROUP_NOT_FREE");
  // Unlisted (inactive) groups are not offered or joinable.
  await listing(f, "free", { active: false });
  expect((await f.call(f.keys.member, "GET", `/commerce-stripe/spaces/${f.spaceId}/offers`)).json.items).toEqual([]);
  expect((await f.call(f.keys.member, "POST", `/commerce-stripe/groups/${f.groupId}/join`)).status).toBe(404);
});

test("leaving a free group records history only for a membership that was really there", async () => {
  const f = await fixture();
  await listing(f, "free");
  const history = () =>
    db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.communityId, f.communityId), eq(schema.auditLog.action, "accessGroups.removeMember"), eq(schema.auditLog.actorId, f.member.id)));

  // Never joined: leaving is a no-op, not a fabricated "left the group" record.
  const stranger = await f.call(f.keys.member, "POST", `/commerce-stripe/groups/${f.groupId}/leave`);
  expect(stranger.status).toBe(200);
  expect(stranger.json.access.member).toBe(false);
  expect(await history()).toHaveLength(0);
  expect(await membership(f, f.member.id)).toBeNull();

  // Joined then left: exactly one record.
  expect((await f.call(f.keys.member, "POST", `/commerce-stripe/groups/${f.groupId}/join`)).status).toBe(200);
  expect((await f.call(f.keys.member, "POST", `/commerce-stripe/groups/${f.groupId}/leave`)).status).toBe(200);
  expect(await membership(f, f.member.id)).toBeNull();
  expect(await inSpace(f, f.member.id)).toBe(false);
  expect(await history()).toHaveLength(1);
});

test("subscription lifecycle: out-of-order create, renew, past-due grace, cancel at period end, delete, replay and late events", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  const plan = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 900 })).json;

  // customer.subscription.created arrives before checkout.session.completed: stored from the member's linked Customer
  // (created at checkout), so the group is already granted and the later completion just marks the order paid.
  const checkout = await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { accessGroupId: f.groupId, planId: plan.id });
  const session = [...f.stripe.sessions.values()].find((s) => s.metadata.order_id === checkout.json.orderId)!;
  const call = f.stripe.calls.find((c) => c.method === "createCheckoutSession")!.input as any;
  expect(call).toMatchObject({ mode: "subscription", clientReferenceId: f.member.id, metadata: { community_id: f.communityId, group_id: f.groupId, plan_id: plan.id, guest: "0" } });
  expect(call.successUrl).toMatch(new RegExp(`^${WEB}/groups/inner-[a-z0-9-]+/success\\?session_id=\\{CHECKOUT_SESSION_ID\\}$`));
  // The member had no Customer: the checkout made and linked one, so this subscription shows in their one portal.
  expect(call.customerId).toMatch(/^cus_/);
  f.stripe.pay(session.id, "someone-else@example.test");
  const subId = session.subscriptionId!;
  const early = await f.send(subEvent(f, "customer.subscription.created", subId));
  expect(early.json).toMatchObject({ subscriptionId: subId, status: "active", actorId: f.member.id });
  expect((await membership(f, f.member.id))?.source).toBe("purchase");

  const done = await f.send(completed(session));
  expect(done.json).toMatchObject({ status: "paid", subscriptionId: subId });
  expect((await membership(f, f.member.id))?.source).toBe("purchase");
  expect(await inSpace(f, f.member.id)).toBe(true);
  const [customer] = await db.select().from(commerceStripeCustomers).where(eq(commerceStripeCustomers.actorId, f.member.id));
  expect(customer?.customerId).toBe(f.stripe.subscriptions.get(subId)!.customerId);
  // Already in: a second checkout is not charged.
  expect((await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { accessGroupId: f.groupId, planId: plan.id })).json).toMatchObject({ alreadyOwned: true, url: null });

  // Replay of the same event changes nothing.
  const replay = await f.send(early.json && subEvent(f, "customer.subscription.created", subId));
  expect(replay.status).toBe(200);
  const createdEvt = subEvent(f, "customer.subscription.updated", subId);
  expect((await f.send(createdEvt)).json.status).toBe("active");
  expect((await f.send(createdEvt)).json).toMatchObject({ duplicate: true });

  // Renewal: invoice.paid with the next period.
  const sub = f.stripe.subscriptions.get(subId)!;
  sub.currentPeriodEnd = Math.floor(Date.now() / 1000) + 60 * DAY;
  await f.send(invoiceEvent("invoice.paid", subId));
  const [stored] = await db.select().from(commerceStripeSubscriptions).where(eq(commerceStripeSubscriptions.subscriptionId, subId));
  expect(stored!.currentPeriodEnd).toBe(sub.currentPeriodEnd);
  const mine = await f.call(f.keys.member, "GET", "/commerce-stripe/subscriptions/mine");
  expect(mine.json.canManageBilling).toBe(true);
  expect(mine.json.items[0]).toMatchObject({ subscriptionId: subId, status: "active", entitled: true, interval: "month", cancelAtPeriodEnd: false, graceEndsAt: null, targets: [{ type: "group", id: f.groupId, name: "Inner circle" }] });
  expect(new Date(mine.json.items[0].currentPeriodEnd).getTime()).toBe(sub.currentPeriodEnd! * 1000);

  // Past due: access stays during the grace days (3 here), the sweep ends it after, a later payment restores it.
  sub.status = "past_due";
  await f.send(invoiceEvent("invoice.payment_failed", subId));
  expect(await inSpace(f, f.member.id)).toBe(true);
  const pastDue = (await f.call(f.keys.member, "GET", "/commerce-stripe/subscriptions/mine")).json.items[0];
  expect(pastDue).toMatchObject({ status: "past_due", entitled: true });
  expect(pastDue.graceEndsAt).not.toBeNull();
  expect((await sweepSubscriptions(db, f.stripe.client, new Date(Date.now() + 2 * DAY * 1000))).expired).toBe(0);
  expect(await inSpace(f, f.member.id)).toBe(true);
  await sweepSubscriptions(db, f.stripe.client, new Date(Date.now() + 4 * DAY * 1000));
  expect(await membership(f, f.member.id)).toBeNull();
  expect(await inSpace(f, f.member.id)).toBe(false);
  // The sweep's future clock is a test device; a later event is read at the real time, so put syncedAt back.
  await db.update(commerceStripeSubscriptions).set({ syncedAt: new Date() }).where(and(eq(commerceStripeSubscriptions.communityId, f.communityId), eq(commerceStripeSubscriptions.subscriptionId, subId)));
  sub.status = "active";
  await f.send(invoiceEvent("invoice.paid", subId));
  expect((await membership(f, f.member.id))?.source).toBe("purchase");
  const [paidAgain] = await db.select().from(commerceStripeSubscriptions).where(eq(commerceStripeSubscriptions.subscriptionId, subId));
  expect(paidAgain!.pastDueSince).toBeNull();

  // Cancel at period end (Customer Portal): still active in Stripe until then, so access stays.
  sub.cancelAtPeriodEnd = true;
  const cancelEvt = subEvent(f, "customer.subscription.updated", subId);
  await f.send(cancelEvt);
  expect(await inSpace(f, f.member.id)).toBe(true);
  expect((await f.call(f.keys.member, "GET", "/commerce-stripe/subscriptions/mine")).json.items[0]).toMatchObject({ cancelAtPeriodEnd: true, entitled: true });

  // The period ends: deleted. A late "updated" from before (out of order) re-reads Stripe and stays canceled.
  sub.status = "canceled";
  sub.canceledAt = Math.floor(Date.now() / 1000);
  await f.send(subEvent(f, "customer.subscription.deleted", subId));
  expect(await membership(f, f.member.id)).toBeNull();
  expect(await inSpace(f, f.member.id)).toBe(false);
  // The member was told each time their access ended (the grace ran out, then the deletion); the first payment was one
  // purchase, and admins heard about it once.
  expect((await notices(f.member.id, "subscription.access_ended")).map((n) => n.data)).toEqual([{ name: "Inner circle" }, { name: "Inner circle" }]);
  expect((await outbox(f, "purchase.completed")).map((e) => e.payload)).toEqual([
    expect.objectContaining({ communityId: f.communityId, actorId: f.member.id, email: f.member.email, subjectType: "group", subjectId: f.groupId, mode: "subscription", orderId: expect.any(String) }),
  ]);
  expect(await notices(f.admin.id, "subscription.started")).toHaveLength(1);
  await f.send(subEvent(f, "customer.subscription.updated", subId));
  expect(await membership(f, f.member.id)).toBeNull();
  expect((await f.call(f.keys.member, "GET", "/commerce-stripe/subscriptions/mine")).json.items[0]).toMatchObject({ status: "canceled", entitled: false });

  // The admin view lists it with its member.
  const admin = await f.call(f.keys.admin, "GET", "/commerce-stripe/subscriptions");
  expect(admin.json.items[0]).toMatchObject({ subscriptionId: subId, status: "canceled", member: { actorId: f.member.id } });
  expect(admin.json.items[0].stripeUrl).toBe(`https://dashboard.stripe.com/test/subscriptions/${subId}`);
});

test("duplicate checkout: an already-subscribed member is not charged again; a second pending checkout reuses the open session; one Customer is made and reused", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  const plan = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 900 })).json;

  // First checkout: one Customer is made and linked, and the session names it.
  const first = await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { accessGroupId: f.groupId, planId: plan.id });
  expect(first.json.alreadyOwned).toBe(false);
  expect(f.stripe.calls.filter((c) => c.method === "createCustomer").length).toBe(1);
  // The idempotency key carries the lowercased email: Stripe rejects a reused key with different parameters for 24 h.
  expect(f.stripe.calls.find((c) => c.method === "createCustomer")!.input).toMatchObject({ idempotencyKey: `terminus-customer-${f.member.id}-${f.member.email!.toLowerCase()}` });
  const [link] = await db.select().from(commerceStripeCustomers).where(and(eq(commerceStripeCustomers.communityId, f.communityId), eq(commerceStripeCustomers.actorId, f.member.id)));
  const firstSession = [...f.stripe.sessions.values()].find((s) => s.metadata.order_id === first.json.orderId)!;
  expect(firstSession.customerId).toBe(link!.customerId);
  expect(f.stripe.calls.at(-1)!.input).toMatchObject({ customerId: link!.customerId });

  // A second checkout while the first is pending: the same open session URL, no new session.
  const sessionsBefore = f.stripe.calls.filter((c) => c.method === "createCheckoutSession").length;
  const second = await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { accessGroupId: f.groupId, planId: plan.id });
  expect(second.json).toMatchObject({ url: first.json.url, alreadyOwned: false, orderId: first.json.orderId });
  expect(f.stripe.calls.filter((c) => c.method === "createCheckoutSession").length).toBe(sessionsBefore);

  // A different plan for the same group (yearly after monthly) is a different purchase: a new session of its own.
  const year = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "year", amount: 9000 })).json;
  const yearly = await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { accessGroupId: f.groupId, planId: year.id });
  expect(yearly.status).toBe(200);
  expect(yearly.json).toMatchObject({ alreadyOwned: false });
  expect(yearly.json.url).not.toBe(first.json.url);
  expect(f.stripe.calls.filter((c) => c.method === "createCheckoutSession").length).toBe(sessionsBefore + 1);

  // Pay the first: the member subscribes on the one Customer.
  f.stripe.pay(firstSession.id, f.member.email!);
  expect((await f.send(completed(firstSession))).json.status).toBe("paid");
  const subId = firstSession.subscriptionId!;

  // Now the same plan again is refused outright (already subscribed; no new Stripe session), but the other plan (a
  // different purchase, not yet held) is still allowed.
  const sessionsBeforeHeld = f.stripe.calls.filter((c) => c.method === "createCheckoutSession").length;
  const third = await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { accessGroupId: f.groupId, planId: plan.id });
  expect(third.json).toMatchObject({ alreadyOwned: true, url: null });
  expect(f.stripe.calls.filter((c) => c.method === "createCheckoutSession").length).toBe(sessionsBeforeHeld);
  expect((await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { accessGroupId: f.groupId, planId: year.id })).status).toBe(200);

  // A later checkout of another group reuses the same Customer instead of making a second one.
  const otherGroup = (await f.call(f.keys.admin, "POST", "/access-groups", { name: "Second circle" })).json;
  await f.call(f.keys.admin, "PUT", `/commerce-stripe/groups/${otherGroup.id}`, { mode: "subscription", slug: `second-${f.slug.slice(-8)}`, publicSalesPage: false, highlights: [] });
  const otherPlan = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: otherGroup.id, interval: "month", amount: 700 })).json;
  expect((await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { accessGroupId: otherGroup.id, planId: otherPlan.id })).status).toBe(200);
  expect(f.stripe.calls.filter((c) => c.method === "createCustomer").length).toBe(1);
  expect(f.stripe.calls.at(-1)!.input).toMatchObject({ customerId: link!.customerId });
  expect(f.stripe.subscriptions.get(subId)!.customerId).toBe(link!.customerId);

  // Backstop: a second granting subscription for the same member and group (however it happened) warns an admin-side log.
  const warned: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => void warned.push(args.join(" "));
  try {
    f.stripe.subscriptions.set("sub_duplicate", { id: "sub_duplicate", customerId: link!.customerId, email: f.member.email, status: "active", priceIds: [plan.stripePriceId], currentPeriodEnd: Math.floor(Date.now() / 1000) + 30 * DAY, cancelAtPeriodEnd: false, canceledAt: null, livemode: false, metadata: {} });
    expect((await f.send(subEvent(f, "customer.subscription.created", "sub_duplicate"))).status).toBe(200);
  } finally {
    console.warn = original;
  }
  expect(warned.some((w) => w.includes("duplicate subscription") && w.includes("sub_duplicate") && w.includes(subId))).toBe(true);
});

test("a member given the group by an admin keeps it when their subscription ends; checkout reuses their Stripe customer; billing portal", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  const plan = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "year", amount: 9000 })).json;
  expect((await f.call(f.keys.member, "POST", "/commerce-stripe/billing-portal", {})).json.data.reason).toBe("BILLING_NOT_AVAILABLE");
  const subId = await subscribe(f, f.keys.member, f.member.email!, plan.id, { subscriptionEventFirst: true });
  expect((await membership(f, f.member.id))?.source).toBe("purchase");

  const portal = await f.call(f.keys.member, "POST", "/commerce-stripe/billing-portal", { returnPath: "/settings/purchases" });
  expect(portal.status).toBe(200);
  const customerId = f.stripe.subscriptions.get(subId)!.customerId;
  expect(portal.json.url).toBe(`https://billing.stripe.test/p/session/${customerId}`);
  expect(f.stripe.calls.find((c) => c.method === "createBillingPortalSession")!.input).toEqual({ customerId, returnUrl: `${WEB}/settings/purchases` });
  // Another member cannot reach this customer's portal.
  expect((await f.call(f.keys.other, "POST", "/commerce-stripe/billing-portal", {})).status).toBe(400);

  // An admin adds them by hand: the grant becomes manual and survives the subscription's end.
  expect((await f.call(f.keys.admin, "POST", `/access-groups/${f.groupId}/members`, { actorIds: [f.member.id] })).status).toBe(200);
  expect((await membership(f, f.member.id))?.source).toBe("manual");
  const sub = f.stripe.subscriptions.get(subId)!;
  sub.status = "canceled";
  await f.send(subEvent(f, "customer.subscription.deleted", subId));
  expect((await membership(f, f.member.id))?.source).toBe("manual");
  expect(await inSpace(f, f.member.id)).toBe(true);

  // Leaving it to the admin: a new checkout by the same member reuses their Stripe customer.
  await f.call(f.keys.admin, "DELETE", `/access-groups/${f.groupId}/members/${f.member.id}`);
  await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { accessGroupId: f.groupId, planId: plan.id });
  expect(f.stripe.calls.filter((c) => c.method === "createCheckoutSession").at(-1)!.input).toMatchObject({ customerId });
});

test("one-time group: guest checkout on the public page creates the account, grants the group, signs in once; a refund takes it back", async () => {
  const f = await fixture();
  await listing(f, "one_time");
  const plan = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "one_time", amount: 4900 })).json;
  const page = await f.pub("GET", `/commerce-stripe/groups/inner-${f.slug.slice(-8)}`);
  expect(page.status).toBe(200);
  expect(page.json).toMatchObject({ name: "Inner circle", mode: "one_time", purchasable: true, subtitle: "Weekly calls", highlights: ["Calls", "Archive"] });
  expect(page.json.plans).toEqual([{ id: plan.id, interval: "one_time", amount: 4900, currency: "eur", priceDisplay: expect.any(String) }]);
  expect(page.json.spaces.map((s: any) => s.name)).toEqual(["Members lounge"]);
  expect((await f.pub("GET", "/commerce-stripe/groups")).json.items.length).toBe(1);

  // A plan of another mode (a monthly plan on a one-time group) is refused.
  const wrong = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 500 })).json;
  expect((await f.pub("POST", "/commerce-stripe/checkout", { groupSlug: page.json.slug, planId: wrong.id })).json.data.reason).toBe("PLAN_NOT_FOUND");

  const started = await f.pub("POST", "/commerce-stripe/checkout", { groupSlug: page.json.slug, planId: plan.id, locale: "en" });
  expect(started.status).toBe(200);
  const session = [...f.stripe.sessions.values()].find((s) => s.metadata.order_id === started.json.orderId)!;
  const input = f.stripe.calls.filter((c) => c.method === "createCheckoutSession").at(-1)!.input as any;
  expect(input.mode).toBe("payment");
  const claim = new URL(input.successUrl.replace("{CHECKOUT_SESSION_ID}", session.id)).searchParams.get("claim")!;
  const email = `Guest-${crypto.randomUUID().slice(0, 8)}@Example.test`;
  f.stripe.pay(session.id, email);
  expect((await f.send(completed(session))).json.status).toBe("paid");
  const order = (await db.select().from(commerceStripeOrders).where(eq(commerceStripeOrders.checkoutSessionId, session.id)))[0]!;
  expect(order).toMatchObject({ targetType: "group", accessGroupId: f.groupId, planId: plan.id, mode: "payment", guest: true, accountCreated: true });
  expect((await membership(f, order.actorId!))?.source).toBe("purchase");
  const [bought] = await outbox(f, "purchase.completed");
  expect(bought?.payload).toMatchObject({ communityId: f.communityId, actorId: order.actorId, email: email.toLowerCase(), subjectType: "group", subjectId: f.groupId, mode: "payment", orderId: order.id, guest: true, newAccount: true });
  expect((await notices(f.admin.id, "group.purchased")).map((n) => n.data)).toEqual([expect.objectContaining({ orderId: order.id, name: "Inner circle" })]);
  // The buyer's confirmation: transactional, names the group, links it, and tells the new account how to sign in.
  const [confirmation] = await mailFor(bought!);
  expect(confirmation).toMatchObject({ to: email.toLowerCase(), subject: "You're in: Inner circle" });
  expect(confirmation!.unsubscribeUrl).toBeUndefined();
  expect(confirmation!.text).toContain(`${WEB}/groups/${page.json.slug}`);
  expect(confirmation!.text).toContain(`We created your account with this email`);
  expect(confirmation!.text).toContain(`${WEB}/login?email=`);

  const status = await f.pub("GET", `/commerce-stripe/orders/${session.id}`);
  expect(status.json).toMatchObject({ status: "paid", mode: "payment", group: { id: f.groupId, slug: page.json.slug, name: "Inner circle" }, course: { id: null }, claimable: true });
  const claimed = await f.pub("POST", `/commerce-stripe/orders/${session.id}/claim`, { claim });
  expect(claimed.status).toBe(200);
  expect(claimed.json).toMatchObject({ accessGroupId: f.groupId, courseId: null });
  expect((await f.pub("POST", `/commerce-stripe/orders/${session.id}/claim`, { claim })).status).toBe(400);

  // Listed in the admin orders with its group; a full refund takes the group back.
  const orders = await f.call(f.keys.admin, "GET", "/commerce-stripe/orders");
  expect(orders.json.items[0]).toMatchObject({ group: { id: f.groupId, name: "Inner circle" }, course: { id: null }, mode: "payment" });
  await f.send(evt("charge.refunded", { id: "ch_1", object: "charge", payment_intent: session.paymentIntentId, amount: 4900, amount_refunded: 4900, refunded: true }));
  expect(await membership(f, order.actorId!)).toBeNull();
  const [refund] = await outbox(f, "purchase.refunded");
  expect(refund?.payload).toMatchObject({ communityId: f.communityId, actorId: order.actorId, email: email.toLowerCase(), subjectType: "group", subjectId: f.groupId, mode: "payment", orderId: order.id });
  const [refundMail] = await mailFor(refund!);
  expect(refundMail).toMatchObject({ to: email.toLowerCase(), subject: "Refund issued: Inner circle" });

  // Guests cannot buy a group whose sales page is off.
  await listing(f, "one_time", { publicSalesPage: false });
  expect((await f.pub("POST", "/commerce-stripe/checkout", { groupSlug: page.json.slug, planId: plan.id })).status).toBe(404);
  expect((await f.pub("GET", `/commerce-stripe/groups/${page.json.slug}`)).status).toBe(404);
});

test("a recovered session (no order of ours) only grants when it names our plan for that target; otherwise it is held and no account is made", async () => {
  const f = await fixture();
  await listing(f, "one_time");
  const plan = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "one_time", amount: 4900 })).json;
  const base = { mode: "payment", payment_status: "paid", status: "complete", client_reference_id: null, total_details: { amount_discount: 0 }, currency: "eur", livemode: false, created: Math.floor(Date.now() / 1000), object: "checkout.session" };
  const cheapEmail = `cheap-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const cheap = await f.send(evt("checkout.session.completed", { ...base, id: `cs_ext_${crypto.randomUUID().slice(0, 8)}`, payment_intent: "pi_cheap", amount_total: 100, customer_details: { email: cheapEmail }, metadata: { community_id: f.communityId, group_id: f.groupId, plan_id: plan.id } }));
  expect(cheap.json.status).toBe("needs_review");
  expect((await db.select().from(schema.users).where(eq(schema.users.email, cheapEmail))).length).toBe(0);
  const fullEmail = `full-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const full = await f.send(evt("checkout.session.completed", { ...base, id: `cs_ext_${crypto.randomUUID().slice(0, 8)}`, payment_intent: "pi_full", amount_total: 4900, customer_details: { email: fullEmail }, metadata: { community_id: f.communityId, group_id: f.groupId, plan_id: plan.id } }));
  expect(full.json.status).toBe("paid");
});

test("course subscriptions: monthly plan on a paid course, offered next to the one-time price, grants a purchase enrollment while active", async () => {
  const f = await fixture();
  const course = await f.call(f.keys.admin, "POST", "/courses", { name: "Course club", visibility: "open", access: "paid", slug: `club-${f.slug.slice(-8)}`, publicSalesPage: true });
  const courseId = course.json.id as string;
  await f.call(f.keys.admin, "PUT", `/commerce-stripe/courses/${courseId}/price`, { amount: 19900, currency: "eur" });
  expect((await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { courseId, interval: "one_time", amount: 100 })).status).toBe(400);
  const plan = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { courseId, interval: "month", amount: 1500 })).json;
  expect((await f.call(f.keys.admin, "GET", `/commerce-stripe/courses/${courseId}/plans`)).json.items.map((p: any) => p.id)).toEqual([plan.id]);
  const view = await f.call(f.keys.member, "GET", `/courses/${courseId}`);
  expect(view.json.purchase.options.map((o: any) => [o.interval, o.planId, o.amount])).toEqual([["one_time", null, 19900], ["month", plan.id, 1500]]);
  const pub = await f.pub("GET", `/courses/club-${f.slug.slice(-8)}`);
  expect(pub.json.offer.options.length).toBe(2);

  const checkout = await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { courseId, planId: plan.id });
  expect(checkout.status).toBe(200);
  const session = [...f.stripe.sessions.values()].find((s) => s.metadata.order_id === checkout.json.orderId)!;
  expect(session.mode).toBe("subscription");
  f.stripe.pay(session.id, f.member.email!);
  await f.send(completed(session));
  const enrolled = async () => (await db.select().from(schema.courseEnrollments).where(and(eq(schema.courseEnrollments.courseId, courseId), eq(schema.courseEnrollments.actorId, f.member.id))))[0] ?? null;
  expect((await enrolled())?.source).toBe("purchase");
  // The first payment is a purchase (course.purchased stays for one-time course sales only).
  expect(await outbox(f, "course.purchased")).toHaveLength(0);
  const [started] = await outbox(f, "purchase.completed");
  expect(started?.payload).toMatchObject({ actorId: f.member.id, subjectType: "course", subjectId: courseId, mode: "subscription" });
  expect(await notices(f.admin.id, "subscription.started")).toHaveLength(1);
  // The member's own language wins over the community's default.
  await db.update(schema.actors).set({ language: "en" }).where(eq(schema.actors.id, f.member.id));
  const [mail] = await mailFor(started!);
  expect(mail).toMatchObject({ to: f.member.email, subject: "You're enrolled: Course club" });
  expect(mail!.text).toContain(`${WEB}/settings/purchases`);
  expect(mail!.text).not.toContain("/login?email=");
  expect((await f.call(f.keys.member, "GET", "/commerce-stripe/purchases")).json.items).toEqual([]);
  f.stripe.subscriptions.get(session.subscriptionId!)!.status = "unpaid";
  await f.send(subEvent(f, "customer.subscription.updated", session.subscriptionId!));
  expect(await enrolled()).toBeNull();
  expect((await notices(f.member.id, "subscription.access_ended")).map((n) => n.data)).toEqual([{ name: "Course club" }]);
});

test("importing existing Stripe subscriptions: adopted price ids map to the group; only a verified email matches a member", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  f.stripe.prices.set("price_legacy_monthly", { id: "price_legacy_monthly", productId: "prod_legacy", unitAmount: 1000, currency: "eur", active: true, type: "recurring", recurringInterval: "month", recurringIntervalCount: 1 });
  await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", priceId: "price_legacy_monthly" });
  // A verified account and an unverified one with the emails on two existing subscriptions.
  const verifiedEmail = `verified-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const unverifiedEmail = `unverified-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const [u1, u2] = await db
    .insert(schema.users)
    .values([
      { id: Bun.randomUUIDv7(), name: "V", email: verifiedEmail, emailVerified: true },
      { id: Bun.randomUUIDv7(), name: "U", email: unverifiedEmail, emailVerified: false },
    ])
    .returning();
  const [a1, a2] = await db
    .insert(schema.actors)
    .values([
      { communityId: f.communityId, kind: "human", handle: "verified", displayName: "Verified", email: verifiedEmail, userId: u1!.id },
      { communityId: f.communityId, kind: "human", handle: "unverified", displayName: "Unverified", email: unverifiedEmail, userId: u2!.id },
    ])
    .returning();
  const legacy = (id: string, email: string, priceIds = ["price_legacy_monthly"]): SubscriptionFacts => ({ id, customerId: `cus_${id}`, email, status: "active", priceIds, currentPeriodEnd: Math.floor(Date.now() / 1000) + 10 * DAY, cancelAtPeriodEnd: false, canceledAt: null, livemode: false, metadata: {} });
  f.stripe.subscriptions.set("sub_legacy_1", legacy("sub_legacy_1", verifiedEmail));
  f.stripe.subscriptions.set("sub_legacy_2", legacy("sub_legacy_2", unverifiedEmail));
  f.stripe.subscriptions.set("sub_unrelated", legacy("sub_unrelated", verifiedEmail, ["price_someone_else"]));
  const result = await f.call(f.keys.admin, "POST", "/commerce-stripe/subscriptions/import");
  expect(result.json).toEqual({ checked: 3, imported: 2, unmatched: 1 });
  expect((await membership(f, a1!.id))?.source).toBe("purchase");
  expect(await membership(f, a2!.id)).toBeNull();
  // Each listed subscription is re-read under the lock before it is stored (a webhook may have changed it meanwhile).
  expect(f.stripe.calls.filter((c) => c.method === "retrieveSubscription").map((c) => c.input).sort()).toEqual(["sub_legacy_1", "sub_legacy_2"]);
  // An email-only match grants access but never links that Stripe Customer as the member's billing portal.
  expect(await db.select().from(commerceStripeCustomers).where(and(eq(commerceStripeCustomers.communityId, f.communityId), eq(commerceStripeCustomers.actorId, a1!.id)))).toEqual([]);
  // The member is in the group, yet has no portal: the Customer on their subscription is the payer's, not theirs.
  expect((await membership(f, a1!.id))?.source).toBe("purchase");
  expect(await inSpace(f, a1!.id)).toBe(true);
  expect((await f.call(f.keys.admin, "GET", "/commerce-stripe/subscriptions")).json.items.find((s: any) => s.subscriptionId === "sub_legacy_1").member.actorId).toBe(a1!.id);
  const mine = await apiCall(f, a1!, "GET", "/commerce-stripe/subscriptions/mine");
  expect(mine.status).toBe(200);
  expect(mine.json).toMatchObject({ canManageBilling: false, items: [{ subscriptionId: "sub_legacy_1", status: "active" }] });
  const portal = await apiCall(f, a1!, "POST", "/commerce-stripe/billing-portal", {});
  expect(portal.status).toBe(400);
  expect(portal.json.data.reason).toBe("BILLING_NOT_AVAILABLE");
  expect(f.stripe.calls.some((c) => c.method === "createBillingPortalSession")).toBe(false);
  f.stripe.subscriptions.get("sub_legacy_1")!.cancelAtPeriodEnd = true;
  await f.send(subEvent(f, "customer.subscription.updated", "sub_legacy_1"));
  expect(await db.select().from(commerceStripeCustomers).where(and(eq(commerceStripeCustomers.communityId, f.communityId), eq(commerceStripeCustomers.actorId, a1!.id)))).toEqual([]);
  expect((await apiCall(f, a1!, "GET", "/commerce-stripe/subscriptions/mine")).json.canManageBilling).toBe(false);
  // Events for a subscription on someone else's price are not this community's business.
  const ignored = await f.send(subEvent(f, "customer.subscription.updated", "sub_unrelated"));
  expect(ignored.json).toMatchObject({ ignored: true });
  expect((await db.select().from(commerceStripePlans).where(eq(commerceStripePlans.communityId, f.communityId))).find((p) => p.stripePriceId === "price_legacy_monthly")?.adopted).toBe(true);
});

test("guest subscription checkout: another member's email grants access but never their billing portal; a new account's checkout does", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  const plan = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 900 })).json;

  // A guest types an existing member's verified email: the member gets the group, never the payer's Customer.
  const victimEmail = `victim-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const [u] = await db.insert(schema.users).values({ id: Bun.randomUUIDv7(), name: "Victim", email: victimEmail, emailVerified: true }).returning();
  const [victim] = await db.insert(schema.actors).values({ communityId: f.communityId, kind: "human", handle: "victim", displayName: "Victim", email: victimEmail, userId: u!.id }).returning();
  const byEmail = await guestCheckout(f, plan.id, victimEmail);
  expect(byEmail.order.actorId).toBe(victim!.id);
  expect(byEmail.order.accountCreated).toBe(false);
  expect((await membership(f, victim!.id))?.source).toBe("purchase");
  expect(await db.select().from(commerceStripeCustomers).where(and(eq(commerceStripeCustomers.communityId, f.communityId), eq(commerceStripeCustomers.actorId, victim!.id)))).toEqual([]);
  expect((await apiCall(f, victim!, "GET", "/commerce-stripe/subscriptions/mine")).json.canManageBilling).toBe(false);
  const refused = await apiCall(f, victim!, "POST", "/commerce-stripe/billing-portal", {});
  expect(refused.status).toBe(400);
  expect(refused.json.data.reason).toBe("BILLING_NOT_AVAILABLE");

  // A guest with a fresh email: this purchase creates the account, so its Customer is theirs and the portal works.
  const freshEmail = `fresh-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const fresh = await guestCheckout(f, plan.id, freshEmail);
  expect(fresh.order.accountCreated).toBe(true);
  expect(fresh.order.actorId).not.toBe(victim!.id);
  const payerCustomer = f.stripe.subscriptions.get(fresh.session.subscriptionId!)!.customerId;
  const [link] = await db.select().from(commerceStripeCustomers).where(and(eq(commerceStripeCustomers.communityId, f.communityId), eq(commerceStripeCustomers.actorId, fresh.order.actorId!)));
  expect(link?.customerId).toBe(payerCustomer);
  const [freshActor] = await db.select().from(schema.actors).where(eq(schema.actors.id, fresh.order.actorId!));
  const mine = await apiCall(f, freshActor!, "GET", "/commerce-stripe/subscriptions/mine");
  expect(mine.json.canManageBilling).toBe(true);
  const portal = await apiCall(f, freshActor!, "POST", "/commerce-stripe/billing-portal", {});
  expect(portal.status).toBe(200);
  expect(portal.json.url).toBe(`https://billing.stripe.test/p/session/${payerCustomer}`);

  // That account now has a granting subscription, but the guest email is only a hint: the checkout is not refused (a
  // distinct answer would tell an unauthenticated caller which emails hold a subscription). A second subscription to
  // the same group is caught by the webhook warning instead.
  const sessionsBefore = f.stripe.calls.filter((c) => c.method === "createCheckoutSession").length;
  const again = await f.pub("POST", "/commerce-stripe/checkout", { groupSlug: `inner-${f.slug.slice(-8)}`, planId: plan.id, email: freshEmail });
  expect(again.status).toBe(200);
  expect(f.stripe.calls.filter((c) => c.method === "createCheckoutSession").length).toBe(sessionsBefore + 1);
});

test("a free join survives a purchase of the same group ending while the group is free", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  f.stripe.prices.set("price_free_later", { id: "price_free_later", productId: "prod_x", unitAmount: 900, currency: "eur", active: true, type: "recurring", recurringInterval: "month", recurringIntervalCount: 1 });
  expect((await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", priceId: "price_free_later" })).status).toBe(200);
  await listing(f, "free");
  expect((await f.call(f.keys.member, "POST", `/commerce-stripe/groups/${f.groupId}/join`)).status).toBe(200);
  // An old subscription of the member's (linked Customer) on the group's earlier plan comes in.
  await db.insert(commerceStripeCustomers).values({ communityId: f.communityId, actorId: f.member.id, customerId: "cus_free_later" });
  f.stripe.subscriptions.set("sub_free_later", { id: "sub_free_later", customerId: "cus_free_later", email: null, status: "active", priceIds: ["price_free_later"], currentPeriodEnd: Math.floor(Date.now() / 1000) + 10 * DAY, cancelAtPeriodEnd: false, canceledAt: null, livemode: false, metadata: {} });
  expect((await f.send(subEvent(f, "customer.subscription.created", "sub_free_later"))).json).toMatchObject({ actorId: f.member.id });
  expect((await membership(f, f.member.id))?.source).toBe("self");
  f.stripe.subscriptions.get("sub_free_later")!.status = "canceled";
  await f.send(subEvent(f, "customer.subscription.deleted", "sub_free_later"));
  expect((await membership(f, f.member.id))?.source).toBe("self");
  expect(await inSpace(f, f.member.id)).toBe(true);
});

test("a subscription event for a price that is not this community's is answered without reading Stripe", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 900 });
  f.stripe.subscriptions.set("sub_not_ours", { id: "sub_not_ours", customerId: "cus_elsewhere", email: "someone@example.test", status: "active", priceIds: ["price_another_product"], currentPeriodEnd: Math.floor(Date.now() / 1000) + 10 * DAY, cancelAtPeriodEnd: false, canceledAt: null, livemode: false, metadata: {} });
  const before = f.stripe.calls.filter((c) => c.method === "retrieveSubscription").length;
  const event = evt("customer.subscription.updated", { id: "sub_not_ours", object: "subscription", metadata: {}, items: { data: [{ price: { id: "price_another_product" } }] } });
  const result = await f.send(event);
  expect(result.status).toBe(200);
  expect(result.json).toMatchObject({ ignored: true });
  expect(f.stripe.calls.filter((c) => c.method === "retrieveSubscription").length).toBe(before);
});

test("a completed subscription checkout whose Stripe read fails is retried by Stripe: the event is not left marked as applied", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  const plan = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 900 })).json;
  const checkout = await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { accessGroupId: f.groupId, planId: plan.id });
  const session = [...f.stripe.sessions.values()].find((s) => s.metadata.order_id === checkout.json.orderId)!;
  f.stripe.pay(session.id, f.member.email!);
  const subId = session.subscriptionId!;
  f.stripe.failSubscriptionReads.set(subId, ["Stripe is unavailable"]);

  const event = completed(session);
  expect((await f.send(event)).status).toBe(500);
  // The order was paid, but nothing bound the subscription yet; the retry of the same delivery must run it again.
  const [order] = await db.select().from(commerceStripeOrders).where(eq(commerceStripeOrders.checkoutSessionId, session.id));
  expect(order?.status).toBe("paid");
  // Stripe delivers the same event id again.
  expect((await f.send(event)).status).toBe(200);
  expect((await membership(f, f.member.id))?.source).toBe("purchase");
  expect(await inSpace(f, f.member.id)).toBe(true);
});

test("the sweep sends a subscription whose read keeps failing to the back of the queue instead of retrying it first forever", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  const plan = await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 1200 });
  const subId = await subscribe(f, f.keys.member, f.member.email!, plan.json.id);
  f.stripe.failSubscriptionReads.set(subId, ["Stripe is unavailable"]);
  const old = new Date(Date.now() - 3 * DAY * 1000);
  const mine = and(eq(commerceStripeSubscriptions.communityId, f.communityId), eq(commerceStripeSubscriptions.subscriptionId, subId));
  await db.update(commerceStripeSubscriptions).set({ syncedAt: old }).where(mine);
  const now = new Date();
  const result = await sweepSubscriptions(db, f.stripe.client, now);
  expect(result.failed).toBeGreaterThanOrEqual(1);
  const [row] = await db.select().from(commerceStripeSubscriptions).where(mine);
  expect(row!.syncedAt.getTime()).toBe(now.getTime());
  expect(row!.status).toBe("active");
});

test("the sweep ends a subscription Stripe says does not exist: access is taken back and the member is told", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  const plan = await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 1200 });
  const subId = await subscribe(f, f.keys.member, f.member.email!, plan.json.id);
  expect(await inSpace(f, f.member.id)).toBe(true);
  f.stripe.gone.add(subId);
  const mine = and(eq(commerceStripeSubscriptions.communityId, f.communityId), eq(commerceStripeSubscriptions.subscriptionId, subId));
  await db.update(commerceStripeSubscriptions).set({ syncedAt: new Date(Date.now() - 3 * DAY * 1000) }).where(mine);
  await sweepSubscriptions(db, f.stripe.client, new Date());
  const [row] = await db.select().from(commerceStripeSubscriptions).where(mine);
  expect(row!.status).toBe("canceled");
  expect(await membership(f, f.member.id)).toBeNull();
  expect(await inSpace(f, f.member.id)).toBe(false);
  expect(await notices(f.member.id, "subscription.access_ended")).toHaveLength(1);
  // A later sweep does not pick it up again (ended subscriptions are not re-read).
  await db.update(commerceStripeSubscriptions).set({ syncedAt: new Date(Date.now() - 3 * DAY * 1000) }).where(mine);
  const reads = () => f.stripe.calls.filter((c) => c.method === "retrieveSubscription" && c.input === subId).length;
  const before = reads();
  await sweepSubscriptions(db, f.stripe.client, new Date());
  expect(reads()).toBe(before);
});

test("a subscription of the other mode that the configured key cannot see is left alone, not ended", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  const plan = await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 1200 });
  const subId = await subscribe(f, f.keys.member, f.member.email!, plan.json.id);
  const keyEnv = `${envPrefixFor(f.slug)}SECRET_KEY`;
  await setConfig(db, f.communityId, { stripeKeyEnv: keyEnv, webhookSecretEnv: envName }, f.slug);
  process.env[keyEnv] = fakeLiveKey("wrongmode");
  try {
    f.stripe.gone.add(subId);
    const mine = and(eq(commerceStripeSubscriptions.communityId, f.communityId), eq(commerceStripeSubscriptions.subscriptionId, subId));
    await db.update(commerceStripeSubscriptions).set({ syncedAt: new Date(Date.now() - 3 * DAY * 1000) }).where(mine);
    const now = new Date();
    await sweepSubscriptions(db, f.stripe.client, now);
    const [row] = await db.select().from(commerceStripeSubscriptions).where(mine);
    expect(row!).toMatchObject({ status: "active", canceledAt: null });
    expect(row!.syncedAt.getTime()).toBe(now.getTime());
  } finally {
    delete process.env[keyEnv];
  }
});

test("charging subscriptions of a group: the admin sees what keep billing after its plans stop, with Stripe links", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  const plan = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 900 })).json;
  const activeSub = await subscribe(f, f.keys.member, f.member.email!, plan.id);
  // A second member subscribes, then cancels: their subscription no longer charges.
  const otherSub = await subscribe(f, f.keys.other, f.other.email!, plan.id);
  f.stripe.subscriptions.get(otherSub)!.status = "canceled";
  await f.send(subEvent(f, "customer.subscription.deleted", otherSub));

  const charging = await f.call(f.keys.admin, "GET", `/commerce-stripe/groups/${f.groupId}/subscriptions`);
  expect(charging.status).toBe(200);
  expect(charging.json.total).toBe(1);
  expect(charging.json.items[0]).toMatchObject({
    subscriptionId: activeSub,
    status: "active",
    member: { actorId: f.member.id },
    stripeUrl: `https://dashboard.stripe.com/test/subscriptions/${activeSub}`,
  });
  expect(new Date(charging.json.items[0].currentPeriodEnd).getTime()).toBeGreaterThan(Date.now());

  // The list carries the count too, so the group card can warn before plans are stopped or the group deleted.
  const groups = await f.call(f.keys.admin, "GET", "/commerce-stripe/groups");
  expect(groups.json.items.find((g: any) => g.accessGroupId === f.groupId).chargingSubscriptions).toBe(1);

  // Members cannot read it.
  expect((await f.call(f.keys.member, "GET", `/commerce-stripe/groups/${f.groupId}/subscriptions`)).status).toBe(403);
});

test("a checkout binding whose subscription facts were written by a later read still gets the member and the group (stale facts, hints applied)", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  const plan = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 900 })).json;
  const checkout = await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { accessGroupId: f.groupId, planId: plan.id });
  const session = [...f.stripe.sessions.values()].find((s) => s.metadata.order_id === checkout.json.orderId)!;
  f.stripe.pay(session.id, f.member.email!);
  const subId = session.subscriptionId!;
  const customerId = f.stripe.subscriptions.get(subId)!.customerId;

  // A subscription event's read starts after the completed event's read and lands first: it writes the row with no
  // member (its own event carries none, and nothing links the Customer yet). It runs while the completed event's read
  // is in flight, i.e. before that read takes the lock.
  f.stripe.setReadHook(async () => {
    const writtenAt = new Date(Date.now() + 5_000);
    await db
      .insert(commerceStripeSubscriptions)
      .values({ communityId: f.communityId, subscriptionId: subId, customerId, actorId: null, status: "active", priceIds: [plan.stripePriceId], syncedAt: writtenAt })
      .onConflictDoUpdate({ target: [commerceStripeSubscriptions.communityId, commerceStripeSubscriptions.subscriptionId], set: { actorId: null, syncedAt: writtenAt } });
  });
  expect((await f.send(completed(session))).status).toBe(200);
  f.stripe.setReadHook(null);

  // The facts stayed the newer read's, but the checkout's binding was still applied: the member holds the group and
  // the row carries the actor (and its Customer is theirs).
  const [row] = await db.select().from(commerceStripeSubscriptions).where(and(eq(commerceStripeSubscriptions.communityId, f.communityId), eq(commerceStripeSubscriptions.subscriptionId, subId)));
  expect(row!.actorId).toBe(f.member.id);
  expect((await membership(f, f.member.id))?.source).toBe("purchase");
  expect(await inSpace(f, f.member.id)).toBe(true);
  expect((await apiCall(f, f.member, "GET", "/commerce-stripe/subscriptions/mine")).json.canManageBilling).toBe(true);
});

test("deleting the account cancels the member's live subscription in Stripe at once and keeps the record without the email", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  const plan = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 1500 })).json;
  const subId = await subscribe(f, f.keys.member, f.member.email!, plan.id);
  expect((await membership(f, f.member.id))?.source).toBe("purchase");
  const email = f.member.email!;
  const userId = crypto.randomUUID();
  await db.insert(schema.users).values({ id: userId, name: "Member", email, emailVerified: true });
  await db.update(schema.actors).set({ userId }).where(eq(schema.actors.id, f.member.id));

  await deleteMyAccount({ db, session: { user: { id: userId, email } }, viewer: { id: f.member.id, kind: "human", communityId: f.communityId } } as unknown as Ctx, { confirmEmail: email });
  const worker = composeEventHandlers([createCommerceStripeModule(f.stripe.client)]);
  await drainOutboxUntilEmpty(db, worker);
  expect(f.stripe.calls.filter((c) => c.method === "cancelSubscription").map((c) => c.input)).toEqual([subId]);
  const stored = async () => (await db.select().from(commerceStripeSubscriptions).where(and(eq(commerceStripeSubscriptions.communityId, f.communityId), eq(commerceStripeSubscriptions.subscriptionId, subId))))[0]!;
  expect(await stored()).toMatchObject({ status: "canceled", actorId: f.member.id, email: null });
  expect(await membership(f, f.member.id)).toBeNull();
  const [audited] = await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.communityId, f.communityId), eq(schema.auditLog.action, "commerce_stripe.subscription_canceled")));
  expect(audited).toMatchObject({ actorId: f.member.id, payload: { subscriptionId: subId, reason: "account_deleted" } });

  // Stripe's webhook for the cancellation re-reads the subscription: the email Stripe still holds is not stored again.
  expect((await f.send(subEvent(f, "customer.subscription.deleted", subId))).status).toBe(200);
  expect(await stored()).toMatchObject({ status: "canceled", email: null });
  expect(await membership(f, f.member.id)).toBeNull();
});

test("a refused cancel (key lacks Subscriptions write): emails scrubbed, admins told once, no retry loop; the sweep cancels once Stripe accepts", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  const plan = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 1500 })).json;
  const subId = await subscribe(f, f.keys.member, f.member.email!, plan.id);
  const email = f.member.email!;
  const userId = crypto.randomUUID();
  await db.insert(schema.users).values({ id: userId, name: "Member", email, emailVerified: true });
  await db.update(schema.actors).set({ userId }).where(eq(schema.actors.id, f.member.id));
  let refuse = true;
  let attempts = 0;
  const client: CommerceStripeClient = {
    ...f.stripe.client,
    async cancelSubscription(id) {
      attempts++;
      if (refuse) throw Object.assign(new Error("The provided key does not have the required permissions"), { type: "StripePermissionError" });
      return f.stripe.client.cancelSubscription(id);
    },
  };
  const row = async () => (await db.select().from(commerceStripeSubscriptions).where(and(eq(commerceStripeSubscriptions.communityId, f.communityId), eq(commerceStripeSubscriptions.subscriptionId, subId))))[0]!;
  const notices = () => db.select().from(schema.notifications).where(and(eq(schema.notifications.recipientId, f.admin.id), eq(schema.notifications.type, "subscription.cancel_failed")));

  await deleteMyAccount({ db, session: { user: { id: userId, email } }, viewer: { id: f.member.id, kind: "human", communityId: f.communityId } } as unknown as Ctx, { confirmEmail: email });
  const worker = composeEventHandlers([createCommerceStripeModule(client)]);
  await drainOutboxUntilEmpty(db, worker);
  await drainOutboxUntilEmpty(db, worker);
  expect(attempts).toBe(1);
  expect(await row()).toMatchObject({ status: "active", email: null });
  const failures = await notices();
  expect(failures).toHaveLength(1);
  expect(failures[0]!.data).toMatchObject({ subscriptionId: subId, link: expect.stringContaining(subId) });
  const audited = () => db.select().from(schema.auditLog).where(and(eq(schema.auditLog.communityId, f.communityId), eq(schema.auditLog.action, "commerce_stripe.subscription_cancel_failed")));
  expect(await audited()).toHaveLength(1);

  await sweepSubscriptions(db, client, new Date());
  expect(await notices()).toHaveLength(1);
  expect(await audited()).toHaveLength(1);
  expect((await row()).status).toBe("active");

  refuse = false;
  expect((await sweepSubscriptions(db, client, new Date())).cancelled).toBe(1);
  expect(await row()).toMatchObject({ status: "canceled", email: null });
  expect(await membership(f, f.member.id)).toBeNull();
});

/** Deletes the member's account the way the app does, then runs the worker over the outbox. */
async function deleteAccount(f: F, actor: { id: string; email: string | null }, client: CommerceStripeClient) {
  const email = actor.email!;
  const userId = crypto.randomUUID();
  await db.insert(schema.users).values({ id: userId, name: "Member", email, emailVerified: true });
  await db.update(schema.actors).set({ userId }).where(eq(schema.actors.id, actor.id));
  await deleteMyAccount({ db, session: { user: { id: userId, email } }, viewer: { id: actor.id, kind: "human", communityId: f.communityId } } as unknown as Ctx, { confirmEmail: email });
  await drainOutboxUntilEmpty(db, composeEventHandlers([createCommerceStripeModule(client)]));
}

const audits = (f: F, action: string) => db.select().from(schema.auditLog).where(and(eq(schema.auditLog.communityId, f.communityId), eq(schema.auditLog.action, action)));

test("deleting an account never cancels a subscription matched to it by email alone: admins are told to review it", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  const plan = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 900 })).json;
  // Someone checks out as a guest with the member's address: the member gets access, not the payer's billing.
  const { session } = await guestCheckout(f, plan.id, f.member.email!);
  expect((await membership(f, f.member.id))?.source).toBe("purchase");

  await deleteAccount(f, f.member, f.stripe.client);
  await sweepSubscriptions(db, f.stripe.client, new Date());
  expect(f.stripe.calls.filter((c) => c.method === "cancelSubscription")).toHaveLength(0);
  expect(f.stripe.subscriptions.get(session.subscriptionId!)!.status).toBe("active");
  expect(await notices(f.admin.id, "subscription.review_after_deletion")).toHaveLength(1);
  expect(await notices(f.admin.id, "subscription.cancel_failed")).toHaveLength(0);
  expect(await audits(f, "commerce_stripe.subscription_canceled")).toHaveLength(0);
});

test("deleting an account under a key of the other mode cancels nothing, records no cancellation, and the sweep does not retry it forever", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  const plan = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 900 })).json;
  const subId = await subscribe(f, f.keys.member, f.member.email!, plan.id);
  const keyEnv = `${envPrefixFor(f.slug)}SECRET_KEY`;
  await setConfig(db, f.communityId, { stripeKeyEnv: keyEnv, webhookSecretEnv: envName }, f.slug);
  process.env[keyEnv] = fakeLiveKey("othermode");
  try {
    // A live key cannot see the test subscription.
    f.stripe.gone.add(subId);
    await deleteAccount(f, f.member, f.stripe.client);
    await sweepSubscriptions(db, f.stripe.client, new Date());
    await sweepSubscriptions(db, f.stripe.client, new Date());
    expect(f.stripe.calls.filter((c) => c.method === "cancelSubscription")).toHaveLength(0);
    expect(await audits(f, "commerce_stripe.subscription_canceled")).toHaveLength(0);
    expect(await notices(f.admin.id, "subscription.review_after_deletion")).toHaveLength(1);
    expect(await notices(f.admin.id, "subscription.cancel_failed")).toHaveLength(0);
  } finally {
    delete process.env[keyEnv];
  }
});

test("with a live key, test-mode subscriptions and their Stripe Customer are not the member's: no listing, no portal, a new live Customer at checkout", async () => {
  const f = await fixture();
  await listing(f, "subscription");
  const plan = (await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { accessGroupId: f.groupId, interval: "month", amount: 900 })).json;
  const keyEnv = `${envPrefixFor(f.slug)}SECRET_KEY`;
  await setConfig(db, f.communityId, { stripeKeyEnv: keyEnv, webhookSecretEnv: envName }, f.slug);
  process.env[keyEnv] = "rk_test_customers";
  try {
    await subscribe(f, f.keys.member, f.member.email!, plan.id);
    const testCustomer = (await db.select().from(commerceStripeCustomers).where(and(eq(commerceStripeCustomers.communityId, f.communityId), eq(commerceStripeCustomers.actorId, f.member.id))))[0]!.customerId;
    expect((await f.call(f.keys.member, "GET", "/commerce-stripe/subscriptions/mine")).json.items).toHaveLength(1);

    process.env[keyEnv] = fakeLiveKey("customers");
    await sweepSubscriptions(db, f.stripe.client, new Date());
    expect(await membership(f, f.member.id)).toBeNull();
    expect((await f.call(f.keys.member, "GET", "/commerce-stripe/subscriptions/mine")).json).toEqual({ items: [], canManageBilling: false });
    expect((await f.call(f.keys.member, "GET", `/commerce-stripe/catalog/inner-${f.slug.slice(-8)}`)).json.access.subscription).toBeNull();
    expect((await f.call(f.keys.member, "POST", "/commerce-stripe/billing-portal", {})).status).toBe(400);

    const checkout = await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { accessGroupId: f.groupId, planId: plan.id });
    expect(checkout.status).toBe(200);
    const made = f.stripe.calls.filter((c) => c.method === "createCheckoutSession").at(-1)!.input as { customerId?: string };
    expect(made.customerId).toBeDefined();
    expect(made.customerId).not.toBe(testCustomer);
  } finally {
    delete process.env[keyEnv];
  }
});

test("entitlement rule: active and trialing grant, past_due only within grace, the rest never", () => {
  const now = new Date("2026-06-01T00:00:00Z");
  const since = (days: number) => new Date(now.getTime() - days * DAY * 1000);
  expect(subscriptionEntitled({ status: "active", pastDueSince: null }, 7, now)).toBe(true);
  expect(subscriptionEntitled({ status: "trialing", pastDueSince: null }, 7, now)).toBe(true);
  expect(subscriptionEntitled({ status: "past_due", pastDueSince: since(6) }, 7, now)).toBe(true);
  expect(subscriptionEntitled({ status: "past_due", pastDueSince: since(8) }, 7, now)).toBe(false);
  expect(subscriptionEntitled({ status: "past_due", pastDueSince: since(0) }, 0, now)).toBe(false);
  for (const status of ["canceled", "unpaid", "incomplete", "incomplete_expired", "paused"]) expect(subscriptionEntitled({ status, pastDueSince: null }, 7, now)).toBe(false);
});
