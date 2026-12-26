import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import Stripe from "stripe";
import { createAuth } from "@terminus/auth";
import { createApp } from "@terminus/api/app";
import { composeEventHandlers } from "@terminus/api/modules";
import { deleteMyAccount, drainOutboxUntilEmpty, issueApiKey, mergeEventHandlers, notificationEventHandlers, purchaseEventHandlers, settingsFor, type Ctx, type DomainEvent, type PushMessage } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createCommerceStripeModule } from "./index";
import { syncActorAccess } from "./access";
import { sweepSubscriptions } from "./groups";
import { envPrefixFor, MEMBER_CHECKOUT_LIMIT, reserveCheckout, setConfig, stripeSecretKey, stripeWebhookSecret, withCommunityLock } from "./service";
import { commerceStripeCheckoutAttempts, commerceStripeConfig, commerceStripeOrders } from "./schema";
import type { CheckoutSessionSnapshot, CommerceStripeClient } from "./stripe";

/** A made-up key in live mode, assembled here so the source holds nothing shaped like a real one. */
const fakeLiveKey = (label: string) => `rk_live_${label}`;

// Apply core + module migrations first (see README). No Stripe network calls are made: the client is a mock and
// webhooks are signed locally with Stripe's own test header helper.
setDefaultTimeout(60_000);
const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const communityIds: string[] = [];
const signingSecret = "whsec_local_commerce_test_only";
const envName = `STRIPE_COMMERCE_TEST_WEBHOOK_${crypto.randomUUID().replaceAll("-", "_").toUpperCase()}`;
process.env[envName] = signingSecret;
const WEB = "http://web.test";
const ORIGIN = "http://api.test";
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const SECRET_BODY = "PAID-LESSON-BODY-never-public";
const VIDEO_URL = "https://video.example.test/paid-lesson.mp4";

afterAll(async () => {
  for (const id of communityIds) {
    await db.delete(commerceStripeOrders).where(eq(commerceStripeOrders.communityId, id));
    await db.delete(commerceStripeCheckoutAttempts).where(like(commerceStripeCheckoutAttempts.key, `${id}:%`));
    await db.delete(schema.communities).where(eq(schema.communities.id, id));
  }
  delete process.env[envName];
  await db.$client.end();
});

/** An in-memory Stripe: products, prices and checkout sessions; every call is recorded. */
function mockStripe() {
  const calls: { method: string; input: unknown }[] = [];
  const sessions = new Map<string, CheckoutSessionSnapshot>();
  const prices = new Map<string, { id: string; productId: string; unitAmount: number; currency: string; active: boolean; type: "one_time" | "recurring" }>();
  const charges = new Map<string, { amount: number; amountRefunded: number; refunded: boolean; disputed: boolean; receiptUrl: string | null }>();
  let n = 0;
  const client: CommerceStripeClient = {
    async retrievePaymentCharge(pi) {
      calls.push({ method: "retrievePaymentCharge", input: pi });
      return charges.get(pi) ?? { amount: 4900, amountRefunded: 0, refunded: false, disputed: false, receiptUrl: null };
    },
    async retrieveAccount() {
      calls.push({ method: "retrieveAccount", input: null });
      return { id: "acct_test_123", name: "Test Academy" };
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
      return { id: `cus_mock_${++n}` };
    },
    async createPrice(input) {
      calls.push({ method: "createPrice", input });
      const id = `price_mock_${++n}`;
      prices.set(id, { id, productId: input.productId, unitAmount: input.unitAmount, currency: input.currency, active: true, type: "one_time" });
      return { id };
    },
    async archivePrice(id) {
      calls.push({ method: "archivePrice", input: id });
      const p = prices.get(id);
      if (p) p.active = false;
    },
    async retrievePrice(id) {
      calls.push({ method: "retrievePrice", input: id });
      const p = prices.get(id);
      if (!p) throw new Error("No such price");
      return p;
    },
    async createCheckoutSession(input) {
      calls.push({ method: "createCheckoutSession", input });
      const id = `cs_test_${crypto.randomUUID().replaceAll("-", "")}`;
      const price = prices.get(input.priceId);
      sessions.set(id, {
        id,
        paymentStatus: "unpaid",
        status: "open",
        paymentIntentId: null,
        clientReferenceId: input.clientReferenceId ?? null,
        email: input.customerEmail ?? null,
        name: null,
        amountTotal: price?.unitAmount ?? 4900,
        currency: price?.currency ?? "usd",
        metadata: input.metadata,
        livemode: false,
        created: Math.floor(Date.now() / 1000),
      });
      return { id, url: `https://checkout.stripe.test/c/pay/${id}` };
    },
    async retrieveCheckoutSession(id) {
      return sessions.get(id)!;
    },
    async *listCheckoutSessions(input) {
      calls.push({ method: "listCheckoutSessions", input });
      for (const s of sessions.values()) {
        if (input.paymentIntent && s.paymentIntentId !== input.paymentIntent) continue;
        yield s;
      }
    },
    // Course one-time sales never read subscriptions (groups.test.ts covers them).
    async retrieveSubscription(id) {
      throw new Error(`No such subscription: ${id}`);
    },
    async *listSubscriptions() {},
    async createBillingPortalSession() {
      throw new Error("No customer");
    },
    async cancelSubscription(id) {
      throw new Error(`No such subscription: ${id}`);
    },
  };
  /** What Stripe would hold after the buyer paid. */
  const pay = (id: string, email: string, name: string | null = null) => {
    const s = sessions.get(id)!;
    Object.assign(s, { paymentStatus: "paid", status: "complete", paymentIntentId: s.paymentIntentId ?? `pi_${id.slice(8, 30)}`, email, name });
    return s;
  };
  return { client, calls, sessions, prices, charges, pay };
}

let seq = 0;
async function fixture(opts: { joinPolicy?: "open" | "approval" | "invite" } = {}) {
  const slug = `commerce-${crypto.randomUUID()}`;
  const [community] = await db.insert(schema.communities).values({ slug, name: "Commerce test", joinPolicy: opts.joinPolicy ?? "open" }).returning();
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
    limited: await issueApiKey(db, { actorId: admin!.id, name: "limited", scopes: { actions: ["commerce-stripe.read"] } }),
  };
  await setConfig(db, communityId, { stripeKeyEnv: "STRIPE_COMMERCE_TEST_UNUSED_KEY", webhookSecretEnv: envName }, slug);
  const stripe = mockStripe();
  const auth = createAuth({ db, baseURL: ORIGIN, secret: "commerce-test-secret-commerce-test-secret", trustedOrigins: [ORIGIN, WEB], communitySlug: slug });
  const app = createApp(db, [createCommerceStripeModule(stripe.client)], { auth, webUrl: WEB, corsOrigins: [WEB], communitySlug: slug });
  const call = async (key: string, method: string, path: string, body?: unknown) => {
    const res = await app.fetch(new Request(`${ORIGIN}/api/v1${path}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: res.status, json: (await res.json()) as any };
  };
  // A paid course on a public sales page: a free preview lesson and a paid one with a video.
  const courseSlug = `paid-course-${++seq}-${Date.now()}`;
  const created = await call(keys.admin, "POST", "/courses", { name: "Paid course", visibility: "open", access: "paid", slug: courseSlug, publicSalesPage: true, subtitle: "Learn it", outcomes: ["One"], faq: [{ question: "Q?", answer: "A." }] });
  expect(created.status).toBe(200);
  const courseId = created.json.id as string;
  const section = await call(keys.admin, "POST", `/courses/${courseId}/sections`, { title: "Chapter 1" });
  const preview = await call(keys.admin, "POST", `/course-sections/${section.json.id}/lessons`, { title: "Free preview", isPreview: true, blocks: [{ type: "text", doc: doc("free") }] });
  const paid = await call(keys.admin, "POST", `/course-sections/${section.json.id}/lessons`, {
    title: "Paid lesson",
    blocks: [{ type: "text", doc: doc(SECRET_BODY) }, { type: "video", url: VIDEO_URL, durationSeconds: 600 }],
    resources: [{ kind: "file", title: "Slides", url: "https://files.example.test/slides.pdf" }],
  });
  expect((await call(keys.admin, "POST", `/courses/${courseId}/publish`, { lessonIds: [preview.json.id, paid.json.id] })).status).toBe(200);
  const price = await call(keys.admin, "PUT", `/commerce-stripe/courses/${courseId}/price`, { amount: 4900, currency: "usd", allowPromotionCodes: true });
  expect(price.status).toBe(200);
  const send = async (event: unknown, secret = signingSecret, tamper = false) => {
    const payload = JSON.stringify(event);
    const signature = await Stripe.webhooks.generateTestHeaderStringAsync({ payload, secret });
    const res = await app.fetch(new Request(`${ORIGIN}/api/webhooks/commerce-stripe/${communityId}`, { method: "POST", headers: { "stripe-signature": signature }, body: tamper ? `${payload} ` : payload }));
    return { status: res.status, json: (await res.json()) as any };
  };
  const pub = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.fetch(new Request(`${ORIGIN}/api/public${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }));
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) as any, headers: res.headers };
  };
  return { communityId, slug, app, auth, call, send, pub, stripe, keys, admin: admin!, member: member!, other: other!, courseId, courseSlug, previewId: preview.json.id as string, paidLessonId: paid.json.id as string };
}

type F = Awaited<ReturnType<typeof fixture>>;

let eventSeq = 0;
const evt = (type: string, object: unknown) => ({ id: `evt_${crypto.randomUUID().replaceAll("-", "")}`, object: "event", type, created: Math.floor(Date.now() / 1000) + eventSeq++, livemode: false, data: { object } });
const sessionObject = (s: CheckoutSessionSnapshot) => ({
  id: s.id,
  object: "checkout.session",
  payment_status: s.paymentStatus,
  status: s.status,
  payment_intent: s.paymentIntentId,
  client_reference_id: s.clientReferenceId,
  customer_details: { email: s.email, name: s.name },
  amount_total: s.amountTotal,
  total_details: { amount_discount: s.amountDiscount ?? 0 },
  currency: s.currency,
  metadata: s.metadata,
  livemode: false,
  created: s.created,
});
const completed = (s: CheckoutSessionSnapshot) => evt("checkout.session.completed", sessionObject(s));
const refunded = (pi: string, amountRefunded: number, amount = 4900) => evt("charge.refunded", { id: `ch_${pi}`, object: "charge", payment_intent: pi, amount, amount_refunded: amountRefunded, refunded: amountRefunded >= amount, receipt_url: `https://pay.stripe.test/receipts/${pi}` });
const disputed = (pi: string) => evt("charge.dispute.created", { id: `dp_${pi}`, object: "dispute", payment_intent: pi, charge: `ch_${pi}`, amount: 4900 });

async function enrollment(f: F, actorId: string) {
  const [row] = await db.select().from(schema.courseEnrollments).where(and(eq(schema.courseEnrollments.courseId, f.courseId), eq(schema.courseEnrollments.actorId, actorId)));
  return row ?? null;
}
async function orderOf(sessionId: string) {
  const [row] = await db.select().from(commerceStripeOrders).where(eq(commerceStripeOrders.checkoutSessionId, sessionId));
  return row!;
}
async function outbox(f: F, type: string) {
  return db.select().from(schema.outboxEvents).where(and(eq(schema.outboxEvents.type, type), sql`${schema.outboxEvents.payload}->>'communityId' = ${f.communityId}`));
}
async function notices(recipientId: string, type: string) {
  return db.select().from(schema.notifications).where(and(eq(schema.notifications.recipientId, recipientId), eq(schema.notifications.type, type)));
}
/** Runs the worker's purchase mail handlers on one outbox row; returns the emails they sent. */
async function mailFor(row: { id: string; type: string; payload: unknown; createdAt: Date }) {
  const sent: { to: string; subject: string; text: string; language?: string; unsubscribeUrl?: string }[] = [];
  const { subjectType, subjectId, actorId, communityId, ...payload } = row.payload as Record<string, string>;
  const event: DomainEvent = { id: row.id, type: row.type, communityId: communityId!, actorId: actorId!, subjectType: subjectType!, subjectId: subjectId!, payload, createdAt: row.createdAt };
  for (const handler of purchaseEventHandlers({ webUrl: WEB, sendEmail: async (m) => void sent.push(m) })[row.type] ?? []) await handler(event, { db });
  return sent;
}
const nbsp = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");

/** A member checkout, paid in (mock) Stripe; returns the paid session. */
async function memberPays(f: F, key: string, email: string) {
  const checkout = await f.call(key, "POST", "/commerce-stripe/checkout", { courseId: f.courseId });
  expect(checkout.status).toBe(200);
  const session = [...f.stripe.sessions.values()].find((s) => s.metadata.order_id === checkout.json.orderId)!;
  return f.stripe.pay(session.id, email);
}

test("paid course: non-buyers get 403 on lesson content, the webhook grants it once, and the course API exposes the purchase flag", async () => {
  const f = await fixture();
  const course = await f.call(f.keys.member, "GET", `/courses/${f.courseId}`);
  expect(course.json.purchase).toEqual({ priceDisplay: "$49.00", amount: 4900, currency: "usd", purchasable: true, owned: false, options: [{ planId: null, interval: "one_time", amount: 4900, currency: "usd", priceDisplay: "$49.00" }] });
  expect(course.json.lock).toEqual({ kind: "paid" });
  expect(course.json.slug).toBe(f.courseSlug);
  expect(course.json.salesPage.outcomes).toEqual(["One"]);
  // Outline titles stay visible; lesson content does not.
  expect(course.json.sections[0].lessons.map((l: any) => l.title)).toEqual(["Free preview", "Paid lesson"]);
  expect(JSON.stringify(course.json)).not.toContain(VIDEO_URL);
  expect((await f.call(f.keys.member, "GET", `/course-lessons/${f.previewId}`)).status).toBe(200);
  const locked = await f.call(f.keys.member, "GET", `/course-lessons/${f.paidLessonId}`);
  expect(locked.status).toBe(403);
  expect(locked.json.data.reason).toBe("COURSE_LOCK_PAID");
  expect(JSON.stringify(locked.json)).not.toContain(SECRET_BODY);
  expect((await f.call(f.keys.member, "POST", `/courses/${f.courseId}/enroll`)).status).toBe(403);
  const search = await f.call(f.keys.member, "GET", `/course-lessons/search?q=${SECRET_BODY}`);
  expect(search.json.items).toEqual([]);

  const session = await memberPays(f, f.keys.member, f.member.email!);
  const checkoutCall = f.stripe.calls.find((c) => c.method === "createCheckoutSession")!.input as any;
  expect(checkoutCall).toMatchObject({ clientReferenceId: f.member.id, allowPromotionCodes: true, metadata: { community_id: f.communityId, course_id: f.courseId, guest: "0" } });
  expect(checkoutCall.successUrl).toBe(`${WEB}/learn/${f.courseSlug}/success?session_id={CHECKOUT_SESSION_ID}`);
  expect((await orderOf(session.id)).status).toBe("pending");

  const event = completed(session);
  const first = await f.send(event);
  expect(first).toMatchObject({ status: 200, json: { received: true, status: "paid" } });
  expect((await enrollment(f, f.member.id))?.source).toBe("purchase");
  // Stripe redelivers: nothing changes.
  expect((await f.send(event)).json).toMatchObject({ duplicate: true });
  expect(await outbox(f, "course.purchased")).toHaveLength(1);
  const purchases = await outbox(f, "purchase.completed");
  expect(purchases.map((e) => e.payload)).toEqual([
    expect.objectContaining({ communityId: f.communityId, actorId: f.member.id, email: f.member.email, subjectType: "course", subjectId: f.courseId, mode: "payment", orderId: (await orderOf(session.id)).id, guest: false }),
  ]);
  expect(await notices(f.admin.id, "course.purchased")).toHaveLength(1);
  // A member's own purchase: the confirmation links the course and needs no sign-in line.
  const [mail] = await mailFor(purchases[0]!);
  expect(mail!.to).toBe(f.member.email!);
  expect(mail!.text).toContain(`${WEB}/courses/${f.courseId}`);
  expect(mail!.text).not.toContain("/login?email=");

  const lesson = await f.call(f.keys.member, "GET", `/course-lessons/${f.paidLessonId}`);
  expect(lesson.status).toBe(200);
  expect(JSON.stringify(lesson.json.blocks)).toContain(SECRET_BODY);
  expect((await f.call(f.keys.member, "GET", `/courses/${f.courseId}`)).json.purchase).toMatchObject({ owned: true, purchasable: false });
  const again = await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { courseId: f.courseId });
  expect(again.json).toEqual({ url: null, alreadyOwned: true, courseUrl: `${WEB}/courses/${f.courseId}`, orderId: null });
  const mine = await f.call(f.keys.member, "GET", "/commerce-stripe/purchases");
  expect(mine.json.items).toHaveLength(1);
  expect(mine.json.items[0]).toMatchObject({ status: "paid", priceDisplay: "$49.00", course: { id: f.courseId, slug: f.courseSlug } });
  // Others are still out.
  expect((await f.call(f.keys.other, "GET", `/course-lessons/${f.paidLessonId}`)).status).toBe(403);
});

test("a course buyer hears once: one in-app notice, one push and one email (the confirmation), through the worker", async () => {
  const f = await fixture();
  const token = `ExponentPushToken[buyer-${f.communityId}]`;
  await db.insert(schema.pushTokens).values({ actorId: f.member.id, token, platform: "ios" });
  const session = await memberPays(f, f.keys.member, f.member.email!);
  expect((await f.send(completed(session))).status).toBe(200);
  const emails: { to: string; text: string }[] = [];
  const pushes: PushMessage[] = [];
  const deps = {
    webUrl: WEB,
    sendEmail: async (m: { to: string; text: string }) => void emails.push(m),
    push: { send: async (messages: PushMessage[]) => (pushes.push(...messages), messages.map((m) => ({ token: m.to, ok: true }))) },
  };
  const handlers = composeEventHandlers([createCommerceStripeModule(f.stripe.client)], mergeEventHandlers(notificationEventHandlers(deps), purchaseEventHandlers(deps)));
  await drainOutboxUntilEmpty(db, handlers);
  const mine = await db.select().from(schema.notifications).where(eq(schema.notifications.recipientId, f.member.id));
  expect(mine.map((n) => n.type)).toEqual(["purchase.completed"]);
  expect(pushes.filter((p) => p.to === token)).toHaveLength(1);
  const [confirmation, ...more] = emails.filter((m) => m.to === f.member.email);
  expect(more).toHaveLength(0);
  expect(confirmation!.text).toContain(`${WEB}/courses/${f.courseId}`);
}, 60_000);

test("webhook signatures: missing, wrong secret and a changed body are 400 and change nothing", async () => {
  const f = await fixture();
  const session = await memberPays(f, f.keys.member, f.member.email!);
  const event = completed(session);
  const res = await f.app.fetch(new Request(`${ORIGIN}/api/webhooks/commerce-stripe/${f.communityId}`, { method: "POST", body: JSON.stringify(event) }));
  expect(res.status).toBe(400);
  expect((await f.send(event, "whsec_another_endpoint")).status).toBe(400);
  expect((await f.send(event, signingSecret, true)).status).toBe(400);
  expect(await enrollment(f, f.member.id)).toBeNull();
  expect((await f.send(event)).status).toBe(200);
  expect(await enrollment(f, f.member.id)).not.toBeNull();
});

test("a full refund takes back only `purchase` enrollments; a manual grant survives its own refund", async () => {
  const f = await fixture();
  const s1 = await memberPays(f, f.keys.member, f.member.email!);
  await f.send(completed(s1));
  // The other member was granted the course by hand before buying it.
  await f.call(f.keys.admin, "PATCH", `/courses/${f.courseId}/members/${f.other.id}`, { unlockAll: false });
  const manual = await enrollment(f, f.other.id);
  expect(manual?.source).toBe("manual");
  const s2 = f.stripe.pay(await createSessionFor(f, f.other.id), f.other.email!);
  await f.send(completed(s2));
  expect((await enrollment(f, f.other.id))?.source).toBe("manual");

  expect((await f.send(refunded(s1.paymentIntentId!, 4900))).json).toMatchObject({ status: "refunded" });
  expect(await enrollment(f, f.member.id)).toBeNull();
  expect((await orderOf(s1.id)).refundedAt).toBeInstanceOf(Date);
  const [refundEvent] = await outbox(f, "course.refunded");
  expect(refundEvent?.payload).toMatchObject({ kind: "refund", revoked: true, actorId: f.member.id });
  const refunds = await outbox(f, "purchase.refunded");
  expect(refunds.map((e) => e.payload)).toEqual([
    expect.objectContaining({ communityId: f.communityId, actorId: f.member.id, email: f.member.email, subjectType: "course", subjectId: f.courseId, mode: "payment", orderId: (await orderOf(s1.id)).id }),
  ]);
  expect((await mailFor(refunds[0]!))[0]?.to).toBe(f.member.email!);
  expect((await f.call(f.keys.member, "GET", `/course-lessons/${f.paidLessonId}`)).status).toBe(403);

  await f.send(refunded(s2.paymentIntentId!, 4900));
  expect((await orderOf(s2.id)).status).toBe("refunded");
  expect((await enrollment(f, f.other.id))?.source).toBe("manual");
});

/** A checkout session started directly for an actor (as the member's own checkout would). */
async function createSessionFor(f: F, actorId: string) {
  const { startCheckout } = await import("./service");
  const r = await startCheckout(db, { communityId: f.communityId, courseId: f.courseId, webUrl: WEB, actorId, guest: false }, f.stripe.client);
  return [...f.stripe.sessions.values()].find((s) => s.metadata.order_id === r.orderId)!.id;
}

test("a partial refund only marks the order; refunding the rest takes the course back; a dispute takes it back too", async () => {
  const f = await fixture();
  const s = await memberPays(f, f.keys.member, f.member.email!);
  await f.send(completed(s));
  await f.send(refunded(s.paymentIntentId!, 1000));
  expect(await orderOf(s.id)).toMatchObject({ status: "partially_refunded", amountRefunded: 1000 });
  expect((await enrollment(f, f.member.id))?.source).toBe("purchase");
  expect((await outbox(f, "course.refunded"))[0]?.payload).toMatchObject({ kind: "partial_refund", revoked: false });
  expect(await outbox(f, "purchase.refunded")).toHaveLength(0);
  await f.send(refunded(s.paymentIntentId!, 4900));
  expect(await outbox(f, "purchase.refunded")).toHaveLength(1);
  expect(await orderOf(s.id)).toMatchObject({ status: "refunded", amountRefunded: 4900 });
  expect(await enrollment(f, f.member.id)).toBeNull();

  const s2 = f.stripe.pay(await createSessionFor(f, f.other.id), f.other.email!);
  await f.send(completed(s2));
  expect((await f.send(disputed(s2.paymentIntentId!))).json).toMatchObject({ status: "disputed" });
  expect(await enrollment(f, f.other.id)).toBeNull();
  expect((await outbox(f, "course.refunded")).some((e) => (e.payload as any).kind === "dispute")).toBe(true);
});

test("out-of-order events: a refund before the completion never grants; delayed payments grant on async success", async () => {
  const f = await fixture();
  const s = await memberPays(f, f.keys.member, f.member.email!);
  // Our pending order has no payment intent yet: Stripe is asked which session made the payment.
  expect((await f.send(refunded(s.paymentIntentId!, 4900))).json).toMatchObject({ status: "refunded" });
  expect(f.stripe.calls.some((c) => c.method === "listCheckoutSessions" && (c.input as any).paymentIntent === s.paymentIntentId)).toBe(true);
  expect((await f.send(completed(s))).json).toMatchObject({ status: "refunded" });
  expect(await enrollment(f, f.member.id)).toBeNull();
  expect(await outbox(f, "course.purchased")).toHaveLength(0);

  // Delayed payment method: completed (unpaid) → pending, then async success → paid.
  const sid = await createSessionFor(f, f.other.id);
  const pending = { ...f.stripe.sessions.get(sid)!, status: "complete", paymentIntentId: `pi_async_${sid.slice(-8)}` };
  expect((await f.send(completed(pending))).json).toMatchObject({ status: "pending" });
  expect(await enrollment(f, f.other.id)).toBeNull();
  const paid = f.stripe.pay(sid, f.other.email!);
  expect((await f.send(evt("checkout.session.async_payment_succeeded", sessionObject(paid)))).json).toMatchObject({ status: "paid" });
  expect((await enrollment(f, f.other.id))?.source).toBe("purchase");
  // A late "failed" or "expired" never undoes a paid order.
  await f.send(evt("checkout.session.async_payment_failed", sessionObject(paid)));
  await f.send(evt("checkout.session.expired", sessionObject(paid)));
  expect((await orderOf(sid)).status).toBe("paid");
  // Events for another community's sessions are acknowledged and ignored.
  const foreign = { ...paid, id: "cs_test_foreign", metadata: { community_id: crypto.randomUUID(), course_id: f.courseId } };
  expect((await f.send(completed(foreign))).json).toMatchObject({ ignored: true });
});

test("guest checkout: a new email gets an account and the course even when joining needs approval; the success page signs in once", async () => {
  const f = await fixture({ joinPolicy: "approval" });
  const started = await f.pub("POST", "/commerce-stripe/checkout", { slug: f.courseSlug, community: f.slug }, { "x-terminus-client-ip": "203.0.113.7" });
  expect(started.status).toBe(200);
  const session = [...f.stripe.sessions.values()].find((s) => s.metadata.order_id === started.json.orderId)!;
  const input = f.stripe.calls.find((c) => c.method === "createCheckoutSession")!.input as any;
  expect(input.clientReferenceId).toBeUndefined();
  const claim = new URL(input.successUrl.replace("{CHECKOUT_SESSION_ID}", session.id)).searchParams.get("claim")!;
  expect(claim.length).toBeGreaterThan(20);

  const email = `NewBuyer-${crypto.randomUUID().slice(0, 8)}@Example.COM`;
  f.stripe.pay(session.id, `  ${email} `, "New Buyer");
  // Before the webhook the success page sees "pending".
  expect((await f.pub("GET", `/commerce-stripe/orders/${session.id}`)).json.status).toBe("pending");
  expect((await f.send(completed(session))).json).toMatchObject({ status: "paid" });
  const [actor] = await db.select().from(schema.actors).where(and(eq(schema.actors.communityId, f.communityId), eq(schema.actors.email, email.toLowerCase())));
  expect(actor?.status).toBe("active");
  expect((await enrollment(f, actor!.id))?.source).toBe("purchase");
  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, actor!.userId!));
  expect(user?.email).toBe(email.toLowerCase());
  expect((await outbox(f, "course.purchased"))[0]?.payload).toMatchObject({ newAccount: true });
  expect((await outbox(f, "members.joined_by_purchase")).length).toBe(1);

  const status = await f.pub("GET", `/commerce-stripe/orders/${session.id}`);
  expect(status.json).toEqual({ status: "paid", mode: "payment", course: { id: f.courseId, slug: f.courseSlug, name: "Paid course" }, group: null, claimable: true });
  expect(status.text.toLowerCase()).not.toContain("newbuyer");
  expect((await f.pub("POST", `/commerce-stripe/orders/${session.id}/claim`, { claim: "x".repeat(30) })).status).toBe(400);
  const claimed = await f.pub("POST", `/commerce-stripe/orders/${session.id}/claim`, { claim });
  expect(claimed.status).toBe(200);
  expect(claimed.json.courseId).toBe(f.courseId);
  // The browser exchanges the token at Better Auth for the session cookie.
  const verify = await f.app.fetch(new Request(`${ORIGIN}/api/auth/one-time-token/verify`, { method: "POST", headers: { "content-type": "application/json", origin: WEB }, body: JSON.stringify({ token: claimed.json.token }) }));
  expect(verify.status).toBe(200);
  expect(verify.headers.get("set-cookie")).toContain("session_token");
  expect(((await verify.json()) as any).user.email).toBe(email.toLowerCase());
  // Single use: the claim and the token both.
  expect((await f.pub("POST", `/commerce-stripe/orders/${session.id}/claim`, { claim })).status).toBe(400);
  const reuse = await f.app.fetch(new Request(`${ORIGIN}/api/auth/one-time-token/verify`, { method: "POST", headers: { "content-type": "application/json", origin: WEB }, body: JSON.stringify({ token: claimed.json.token }) }));
  expect(reuse.status).toBe(400);
  expect((await f.pub("GET", `/commerce-stripe/orders/${session.id}`)).json.claimable).toBe(false);
});

/** A guest checkout paid at Stripe with `email`; returns the session and the claim from its success URL. */
async function guestPays(f: F, email: string, ip: string) {
  const started = await f.pub("POST", "/commerce-stripe/checkout", { slug: f.courseSlug, community: f.slug }, { "x-terminus-client-ip": ip });
  expect(started.status).toBe(200);
  const session = [...f.stripe.sessions.values()].find((s) => s.metadata.order_id === started.json.orderId)!;
  const input = f.stripe.calls.find((c) => c.method === "createCheckoutSession" && (c.input as any).metadata.order_id === started.json.orderId)!.input as any;
  const claim = new URL(input.successUrl.replace("{CHECKOUT_SESSION_ID}", session.id)).searchParams.get("claim")!;
  f.stripe.pay(session.id, email, "Someone");
  expect((await f.send(completed(session))).json).toMatchObject({ status: "paid" });
  return { session, claim };
}

test("guest checkout with a pre-created admin's or imported member's email: no account, no sign-in; the profile keeps its role and waits for its owner", async () => {
  const f = await fixture();
  // The bootstrap admin (ADMIN_EMAIL) before signing in: a profile with no account yet.
  expect(f.admin).toMatchObject({ role: "admin", userId: null });
  const { session, claim } = await guestPays(f, ` ${f.admin.email!.toUpperCase()} `, "192.0.2.50");
  expect(await orderOf(session.id)).toMatchObject({ status: "paid", actorId: f.admin.id, accountCreated: false });
  const [admin] = await db.select().from(schema.actors).where(eq(schema.actors.id, f.admin.id));
  expect(admin).toMatchObject({ role: "admin", userId: null });
  expect(await db.select().from(schema.users).where(eq(schema.users.email, f.admin.email!))).toHaveLength(0);
  expect((await f.pub("GET", `/commerce-stripe/orders/${session.id}`)).json.claimable).toBe(false);
  expect((await f.pub("POST", `/commerce-stripe/orders/${session.id}/claim`, { claim })).status).toBe(400);
  // The purchase is on the profile (the admin made the course, so their instructor enrollment stays as it is).
  expect(await enrollment(f, f.admin.id)).not.toBeNull();

  // An imported member: the same.
  const importedEmail = `imported-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const [imported] = await db.insert(schema.actors).values({ communityId: f.communityId, kind: "human", handle: `imported${seq++}`, displayName: "Imported", email: importedEmail }).returning();
  const second = await guestPays(f, importedEmail, "192.0.2.51");
  expect(await orderOf(second.session.id)).toMatchObject({ status: "paid", actorId: imported!.id, accountCreated: false });
  expect((await f.pub("POST", `/commerce-stripe/orders/${second.session.id}/claim`, { claim: second.claim })).status).toBe(400);
  expect(await db.select().from(schema.users).where(eq(schema.users.email, importedEmail))).toHaveLength(0);
  const [stillUnclaimed] = await db.select().from(schema.actors).where(eq(schema.actors.id, imported!.id));
  expect(stillUnclaimed).toMatchObject({ role: "member", userId: null });

  // The owner signs in with the email (a verified sign-in makes their account): they claim the profile and its course.
  const ctx = await f.auth.$context;
  const owner = await ctx.internalAdapter.createUser({ email: importedEmail, name: "Imported", emailVerified: true }, { method: "magic-link" } as never);
  const [claimed] = await db.select().from(schema.actors).where(eq(schema.actors.id, imported!.id));
  expect(claimed!.userId).toBe(owner.id);
  expect((await enrollment(f, imported!.id))?.source).toBe("purchase");
});

test("guest checkout, new email: one claim into a one-day session that is never extended; verifying the email revokes it", async () => {
  const f = await fixture();
  const email = `fresh-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const { session, claim } = await guestPays(f, email, "192.0.2.60");
  const order = await orderOf(session.id);
  expect(order).toMatchObject({ accountCreated: true });
  const [actor] = await db.select().from(schema.actors).where(eq(schema.actors.id, order.actorId!));
  expect(actor).toMatchObject({ role: "member" });
  const claimed = await f.pub("POST", `/commerce-stripe/orders/${session.id}/claim`, { claim });
  expect(claimed.status).toBe(200);
  expect((await f.pub("POST", `/commerce-stripe/orders/${session.id}/claim`, { claim })).status).toBe(400);
  const verify = await f.app.fetch(new Request(`${ORIGIN}/api/auth/one-time-token/verify`, { method: "POST", headers: { "content-type": "application/json", origin: WEB }, body: JSON.stringify({ token: claimed.json.token }) }));
  expect(verify.status).toBe(200);
  // A browser-session cookie (no 7-day Max-Age) and `dont_remember`, as a not-remembered sign-in.
  const cookies = verify.headers.getSetCookie();
  const tokenCookies = cookies.filter((c) => /session_token=/.test(c));
  expect(tokenCookies).toHaveLength(1);
  expect(tokenCookies[0]!.toLowerCase()).not.toContain("max-age");
  expect(cookies.some((c) => /dont_remember=/.test(c))).toBe(true);
  const [claimSession] = await db.select().from(schema.sessions).where(eq(schema.sessions.userId, actor!.userId!));
  expect(claimSession!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(24 * 3600_000);
  // A client that drops `dont_remember` still cannot extend it.
  const res = await f.app.fetch(new Request(`${ORIGIN}/api/auth/get-session`, { headers: { cookie: tokenCookies[0]!.split(";")[0]!, origin: WEB } }));
  expect(((await res.json()) as any)?.user?.email).toBe(email);
  const [after] = await db.select().from(schema.sessions).where(eq(schema.sessions.id, claimSession!.id));
  expect(after!.expiresAt.getTime()).toBe(claimSession!.expiresAt.getTime());

  // The email's owner verifies it with a sign-in link: the claim session is revoked, theirs stays.
  const mails: { text: string }[] = [];
  const ownerAuth = createAuth({ db, baseURL: ORIGIN, secret: "commerce-test-secret-commerce-test-secret", trustedOrigins: [ORIGIN, WEB], communitySlug: f.slug, sendEmail: (m) => void mails.push(m) });
  await ownerAuth.api.signInMagicLink({ body: { email, callbackURL: `${WEB}/` }, headers: new Headers({ origin: WEB }) });
  const link = mails[0]!.text.match(/https?:\/\/\S+/)![0];
  const signedIn = await ownerAuth.handler(new Request(link, { headers: { origin: WEB } }));
  expect(signedIn.headers.getSetCookie().some((c) => /session_token=/.test(c))).toBe(true);
  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, actor!.userId!));
  expect(user!.emailVerified).toBe(true);
  const sessions = await db.select().from(schema.sessions).where(eq(schema.sessions.userId, actor!.userId!));
  expect(sessions.map((x) => x.id)).not.toContain(claimSession!.id);
  expect(sessions).toHaveLength(1);
});

test("guest checkout links an existing account by normalized email (no duplicate) and is rate limited per address", async () => {
  const f = await fixture({ joinPolicy: "invite" });
  // The member signed in before (a verified Better Auth user), with different case and spaces at checkout.
  const memberEmail = f.member.email!;
  await f.auth.createVerifiedLogin({ email: memberEmail, password: "password123", name: "Member" });
  const started = await f.pub("POST", "/commerce-stripe/checkout", { courseId: f.courseId, community: f.slug, locale: "en" }, { "x-terminus-client-ip": "198.51.100.1" });
  const session = [...f.stripe.sessions.values()].find((s) => s.metadata.order_id === started.json.orderId)!;
  f.stripe.pay(session.id, `  ${memberEmail.toUpperCase()}  `);
  await f.send(completed(session));
  expect((await enrollment(f, f.member.id))?.source).toBe("purchase");
  const sameEmail = await db.select().from(schema.actors).where(and(eq(schema.actors.communityId, f.communityId), sql`lower(${schema.actors.email}) = ${memberEmail.toLowerCase()}`));
  expect(sameEmail).toHaveLength(1);
  expect((await orderOf(session.id)).actorId).toBe(f.member.id);
  // The payment email is not proof of owning the account: an existing account is never signed into from the success page.
  const claim = new URL((f.stripe.calls.find((c) => c.method === "createCheckoutSession")!.input as any).successUrl).searchParams.get("claim")!;
  expect((await f.pub("GET", `/commerce-stripe/orders/${session.id}`)).json.claimable).toBe(false);
  expect((await f.pub("POST", `/commerce-stripe/orders/${session.id}/claim`, { claim })).status).toBe(400);
  // The success page then says a sign-in link was emailed: the confirmation carries it, for an existing account too.
  const [mail] = await mailFor((await outbox(f, "purchase.completed"))[0]!);
  expect(mail!.to).toBe(memberEmail.toLowerCase());
  expect(mail!.text).toContain(`Sign in with this email (${memberEmail.toLowerCase()})`);
  expect(mail!.text).toContain(`${WEB}/login?email=`);

  for (let i = 0; i < 4; i++) expect((await f.pub("POST", "/commerce-stripe/checkout", { slug: f.courseSlug, community: f.slug }, { "x-terminus-client-ip": "198.51.100.1" })).status).toBe(200);
  const limited = await f.pub("POST", "/commerce-stripe/checkout", { slug: f.courseSlug, community: f.slug }, { "x-terminus-client-ip": "198.51.100.1" });
  expect(limited.status).toBe(429);
  expect(limited.json.data.reason).toBe("CHECKOUT_RATE_LIMITED");
  expect((await f.pub("POST", "/commerce-stripe/checkout", { slug: f.courseSlug, community: f.slug }, { "x-terminus-client-ip": "198.51.100.2" })).status).toBe(200);
});

test("a banned member's email holds the order for review without granting; retry grants after the ban is lifted", async () => {
  const f = await fixture();
  await db.update(schema.actors).set({ status: "banned" }).where(eq(schema.actors.id, f.other.id));
  const started = await f.pub("POST", "/commerce-stripe/checkout", { slug: f.courseSlug, community: f.slug }, { "x-terminus-client-ip": "192.0.2.9" });
  const session = [...f.stripe.sessions.values()].find((s) => s.metadata.order_id === started.json.orderId)!;
  f.stripe.pay(session.id, ` ${f.other.email!.toUpperCase()} `);
  expect((await f.send(completed(session))).json).toMatchObject({ status: "needs_review" });
  expect(await orderOf(session.id)).toMatchObject({ status: "needs_review", reviewReason: "banned", actorId: f.other.id });
  expect(await enrollment(f, f.other.id)).toBeNull();
  expect(await outbox(f, "course.purchased")).toHaveLength(0);
  expect(await outbox(f, "purchase.completed")).toHaveLength(0);
  expect((await f.pub("GET", `/commerce-stripe/orders/${session.id}`)).json).toMatchObject({ status: "needs_review", claimable: false });
  const list = await f.call(f.keys.admin, "GET", "/commerce-stripe/orders?status=needs_review");
  expect(list.json.items.map((o: any) => o.reviewReason)).toEqual(["banned"]);
  // The admins are told once: a retry while the ban stands holds it again quietly.
  const held = await notices(f.admin.id, "order.needs_review");
  expect(held.map((n) => [n.actorId, n.data])).toEqual([[f.other.id, expect.objectContaining({ orderId: list.json.items[0].id, reason: "banned", name: "Paid course" })]]);
  expect((await f.call(f.keys.admin, "POST", `/commerce-stripe/orders/${list.json.items[0].id}/retry`)).json.status).toBe("needs_review");
  expect(await notices(f.admin.id, "order.needs_review")).toHaveLength(1);

  await db.update(schema.actors).set({ status: "active" }).where(eq(schema.actors.id, f.other.id));
  const retried = await f.call(f.keys.admin, "POST", `/commerce-stripe/orders/${list.json.items[0].id}/retry`);
  expect(retried.json.status).toBe("paid");
  expect((await enrollment(f, f.other.id))?.source).toBe("purchase");
  expect((await outbox(f, "purchase.completed")).map((e) => (e.payload as any).actorId)).toEqual([f.other.id]);
});

test("guest checkout in French: the order, Stripe and the new account keep the language; the confirmation is French and says how to sign in", async () => {
  const f = await fixture();
  const started = await f.pub("POST", "/commerce-stripe/checkout", { slug: f.courseSlug, community: f.slug, locale: "fr" }, { "x-terminus-client-ip": "203.0.113.50" });
  expect(started.status).toBe(200);
  const session = [...f.stripe.sessions.values()].find((s) => s.metadata.order_id === started.json.orderId)!;
  expect(f.stripe.calls.find((c) => c.method === "createCheckoutSession")!.input).toMatchObject({ locale: "fr", metadata: { locale: "fr" } });
  expect((await orderOf(session.id)).locale).toBe("fr");
  const email = `acheteur-${crypto.randomUUID().slice(0, 8)}@example.test`;
  f.stripe.pay(session.id, email);
  expect((await f.send(completed(session))).json.status).toBe("paid");
  const [actor] = await db.select().from(schema.actors).where(and(eq(schema.actors.communityId, f.communityId), eq(schema.actors.email, email)));
  expect(actor?.language).toBe("fr");
  const [bought] = await outbox(f, "purchase.completed");
  expect(bought?.payload).toMatchObject({ locale: "fr", guest: true, newAccount: true, email });
  const [mail] = await mailFor(bought!);
  expect(mail).toMatchObject({ to: email, language: "fr" });
  expect(nbsp(mail!.subject)).toBe("Vous êtes inscrit : Paid course");
  expect(mail!.text).toContain(`${WEB}/login?email=`);
  expect(mail!.unsubscribeUrl).toBeUndefined();
  // An unknown language is ignored: the order keeps none, and Stripe picks the page language itself.
  const other = await f.pub("POST", "/commerce-stripe/checkout", { slug: f.courseSlug, community: f.slug, locale: "xx" }, { "x-terminus-client-ip": "203.0.113.50" });
  const otherSession = [...f.stripe.sessions.values()].find((s) => s.metadata.order_id === other.json.orderId)!;
  expect((await orderOf(otherSession.id)).locale).toBeNull();
});

test("the guest rate limit holds under concurrent requests; members have a lenient limit of their own", async () => {
  const f = await fixture();
  const burst = await Promise.all(Array.from({ length: 8 }, () => f.pub("POST", "/commerce-stripe/checkout", { slug: f.courseSlug, community: f.slug }, { "x-terminus-client-ip": "203.0.113.77" })));
  expect(burst.filter((r) => r.status === 200)).toHaveLength(5);
  expect(burst.filter((r) => r.status === 429).map((r) => r.json.data.reason)).toEqual(["CHECKOUT_RATE_LIMITED", "CHECKOUT_RATE_LIMITED", "CHECKOUT_RATE_LIMITED"]);
  expect(f.stripe.calls.filter((c) => c.method === "createCheckoutSession")).toHaveLength(5);

  expect((await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { courseId: f.courseId })).status).toBe(200);
  for (let i = 1; i < MEMBER_CHECKOUT_LIMIT.max; i++) await reserveCheckout(db, `${f.communityId}:member:${f.member.id}`, MEMBER_CHECKOUT_LIMIT);
  await db.delete(commerceStripeOrders).where(and(eq(commerceStripeOrders.communityId, f.communityId), eq(commerceStripeOrders.actorId, f.member.id)));
  const limited = await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { courseId: f.courseId });
  expect(limited.status).toBe(429);
  expect(limited.json.data.reason).toBe("CHECKOUT_RATE_LIMITED");
  // Another member is not affected.
  expect((await f.call(f.keys.other, "POST", "/commerce-stripe/checkout", { courseId: f.courseId })).status).toBe(200);
});

test("livemode: only orders made in the configured key's mode grant, so test purchases stop counting after the switch to a live key", async () => {
  const f = await fixture();
  const keyEnv = `${envPrefixFor(f.slug)}SECRET_KEY`;
  await setConfig(db, f.communityId, { stripeKeyEnv: keyEnv, webhookSecretEnv: envName }, f.slug);
  process.env[keyEnv] = "rk_test_livemodecheck";
  try {
    const s = await memberPays(f, f.keys.member, f.member.email!);
    expect((await f.send(completed(s))).json.status).toBe("paid");
    expect((await enrollment(f, f.member.id))?.source).toBe("purchase");

    process.env[keyEnv] = fakeLiveKey("livemodecheck");
    await withCommunityLock(db, f.communityId, (tx) => syncActorAccess(tx, f.communityId, f.member.id));
    expect(await enrollment(f, f.member.id)).toBeNull();
    // A test-mode payment that reaches a live deployment is recorded but grants nothing.
    const s2 = f.stripe.pay(await createSessionFor(f, f.other.id), f.other.email!);
    expect((await f.send(completed(s2))).json.status).toBe("needs_review");
    expect(await enrollment(f, f.other.id)).toBeNull();
  } finally {
    delete process.env[keyEnv];
  }
});

test("public sales pages: catalog and course by slug show titles, lengths and price, never bodies, resources or video URLs", async () => {
  const f = await fixture();
  const list = await f.pub("GET", `/courses?community=${f.slug}`);
  expect(list.status).toBe(200);
  expect(list.json.items).toHaveLength(1);
  expect(list.json.items[0]).toMatchObject({ slug: f.courseSlug, name: "Paid course", subtitle: "Learn it", access: "paid", lessonCount: 2, totalDurationSeconds: 600, offer: { priceDisplay: "$49.00", amount: 4900, currency: "usd", purchasable: true } });
  const page = await f.pub("GET", `/courses/${f.courseSlug}?community=${f.slug}`);
  expect(page.status).toBe(200);
  expect(page.json.sections).toEqual([{ title: "Chapter 1", lessons: [{ title: "Free preview", durationSeconds: null, isPreview: true, hasVideo: false }, { title: "Paid lesson", durationSeconds: 600, isPreview: false, hasVideo: true }] }]);
  expect(page.json.faq).toEqual([{ question: "Q?", answer: "A." }]);
  for (const body of [list.text, page.text]) {
    expect(body).not.toContain(SECRET_BODY);
    expect(body).not.toContain(VIDEO_URL);
    expect(body).not.toContain("slides.pdf");
    expect(body).not.toContain("blocks");
  }
  // Sales page off, or a secret space: not public.
  await f.call(f.keys.admin, "PATCH", `/courses/${f.courseId}`, { publicSalesPage: false });
  expect((await f.pub("GET", `/courses/${f.courseSlug}?community=${f.slug}`)).status).toBe(404);
  expect((await f.pub("POST", "/commerce-stripe/checkout", { slug: f.courseSlug, community: f.slug })).status).toBe(404);
  await f.call(f.keys.admin, "PATCH", `/courses/${f.courseId}`, { publicSalesPage: true });
  await db.update(schema.spaces).set({ visibility: "secret" }).where(eq(schema.spaces.id, f.courseId));
  expect((await f.pub("GET", `/courses/${f.courseSlug}?community=${f.slug}`)).status).toBe(404);
  expect((await f.pub("GET", `/courses?community=${f.slug}`)).json.items).toEqual([]);
  // Slugs are unique within the community.
  const dup = await f.call(f.keys.admin, "POST", "/courses", { name: "Another", visibility: "open", slug: f.courseSlug });
  expect(dup.status).toBe(409);
  expect(dup.json.data.reason).toBe("COURSE_SLUG_TAKEN");
});

test("pricing: a Product and Price on first save, a new Price (old archived) when the amount changes, adopting an existing price_id", async () => {
  const f = await fixture();
  const created = f.stripe.calls.filter((c) => c.method === "createPrice");
  expect(created).toHaveLength(1);
  expect(f.stripe.calls.filter((c) => c.method === "createProduct")).toHaveLength(1);
  const first = (await f.call(f.keys.admin, "GET", "/commerce-stripe/prices")).json.items[0];
  // Same amount: no new price.
  await f.call(f.keys.admin, "PUT", `/commerce-stripe/courses/${f.courseId}/price`, { amount: 4900, currency: "usd", allowPromotionCodes: false });
  expect(f.stripe.calls.filter((c) => c.method === "createPrice")).toHaveLength(1);
  const changed = await f.call(f.keys.admin, "PUT", `/commerce-stripe/courses/${f.courseId}/price`, { amount: 9900, currency: "cad" });
  expect(changed.json).toMatchObject({ amount: 9900, currency: "cad", priceDisplay: "CA$99.00", courseAccess: "paid", stripeProductId: first.stripeProductId });
  expect(changed.json.stripePriceId).not.toBe(first.stripePriceId);
  expect(f.stripe.calls.find((c) => c.method === "archivePrice")?.input).toBe(first.stripePriceId);
  // An existing Dashboard price (one-time) is adopted with its amount.
  const dashboard = await f.stripe.client.createPrice({ productId: "prod_dashboard", unitAmount: 19900, currency: "usd", metadata: {} });
  const adopted = await f.call(f.keys.admin, "PUT", `/commerce-stripe/courses/${f.courseId}/price`, { priceId: dashboard.id });
  expect(adopted.json).toMatchObject({ stripePriceId: dashboard.id, amount: 19900, stripeProductId: "prod_dashboard" });
  expect((await f.call(f.keys.admin, "PUT", `/commerce-stripe/courses/${f.courseId}/price`, { currency: "usd" })).status).toBe(400);
  // Unlisted: no checkout, buyers keep the course.
  await f.call(f.keys.admin, "DELETE", `/commerce-stripe/courses/${f.courseId}/price`);
  expect((await f.call(f.keys.member, "GET", `/courses/${f.courseId}`)).json.purchase).toMatchObject({ purchasable: false, priceDisplay: null });
  expect((await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { courseId: f.courseId })).json.data.reason).toBe("COURSE_NOT_FOR_SALE");
});

test("admin API, CSV, account status and MCP tools; members, limited keys and pasted secrets are refused", async () => {
  const f = await fixture();
  const s = await memberPays(f, f.keys.member, f.member.email!);
  await f.send(completed(s));
  expect((await f.call(f.keys.member, "GET", "/commerce-stripe/orders")).status).toBe(403);
  expect((await f.call(f.keys.limited, "POST", "/commerce-stripe/reconcile", { days: 1 })).status).toBe(403);
  expect((await f.call(f.keys.limited, "GET", "/commerce-stripe/orders")).status).toBe(200);
  expect((await f.call(f.keys.admin, "PUT", "/commerce-stripe/config", { stripeKeyEnv: "rk_test_do_not_store_a_key", webhookSecretEnv: "whsec_nope" })).status).toBe(400);
  const config = await f.call(f.keys.admin, "GET", "/commerce-stripe/config");
  expect(config.json).toEqual({ config: { stripeKeyEnv: "STRIPE_COMMERCE_TEST_UNUSED_KEY", webhookSecretEnv: envName, automaticTax: false, collectBillingAddress: false, currency: "usd", pastDueGraceDays: 7 } });
  expect(JSON.stringify(config.json)).not.toContain(signingSecret);

  const orders = await f.call(f.keys.admin, "GET", `/commerce-stripe/orders?courseId=${f.courseId}`);
  expect(orders.json.total).toBe(1);
  expect(orders.json.items[0]).toMatchObject({ status: "paid", buyer: { actorId: f.member.id, displayName: "Member" }, priceDisplay: "$49.00", stripeUrl: `https://dashboard.stripe.com/test/payments/${s.paymentIntentId}` });
  const csv = await f.call(f.keys.admin, "GET", "/commerce-stripe/orders/export");
  expect(csv.json.csv.split("\r\n")[0]).toStartWith("created_at,paid_at");
  expect(csv.json.csv).toContain('"49.00"');

  const account = await f.call(f.keys.admin, "GET", "/commerce-stripe/account");
  expect(account.json).toMatchObject({ configured: true, connected: true, account: { id: "acct_test_123", name: "Test Academy" }, webhookSecretPresent: true, webhookUrl: `${WEB}/api/webhooks/commerce-stripe/${f.communityId}`, lastWebhookType: "checkout.session.completed" });
  expect(account.json.webhookEvents).toContain("charge.refunded");
  expect(account.json.lastWebhookAt).not.toBeNull();
  expect(JSON.stringify(account.json)).not.toContain(signingSecret);

  const response = await f.app.fetch(new Request(`${ORIGIN}/mcp`, { method: "POST", headers: { authorization: `Bearer ${f.keys.admin}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) }));
  const names = ((await response.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
  for (const tool of ["commerce-stripe_orders", "commerce-stripe_setPrice", "commerce-stripe_account", "commerce-stripe_reconcile"]) expect(names).toContain(tool);
});

/** A second community on the same instance (not the deployment's), with an admin and their API key. */
async function secondCommunity(f: F) {
  const slug = `second-${crypto.randomUUID()}`;
  const [community] = await db.insert(schema.communities).values({ slug, name: "Second" }).returning();
  communityIds.push(community!.id);
  const [admin] = await db.insert(schema.actors).values({ communityId: community!.id, kind: "human", role: "admin", handle: "admin", displayName: "Second admin", email: `admin-${slug}@example.test` }).returning();
  const key = await issueApiKey(db, { actorId: admin!.id, name: "second", scopes: { actions: ["*"] } });
  return { communityId: community!.id, slug, key, prefix: `STRIPE_${slug.toUpperCase().replaceAll("-", "_")}_`, f };
}

test("another community cannot use the deployment's Stripe variables or probe the environment: STRIPE_<its slug>_… only", async () => {
  const f = await fixture();
  const other = await secondCommunity(f);
  const put = (body: object) => f.call(other.key, "PUT", "/commerce-stripe/config", body);
  // Not STRIPE_ at all (e.g. probing DATABASE_URL), the instance's defaults, the main community's names: refused.
  expect((await put({ stripeKeyEnv: "DATABASE_URL", webhookSecretEnv: "BETTER_AUTH_SECRET" })).status).toBe(400);
  expect((await put({ stripeKeyEnv: "STRIPE_SECRET_KEY", webhookSecretEnv: "STRIPE_WEBHOOK_SECRET" })).status).toBe(400);
  expect((await put({ stripeKeyEnv: "STRIPE_COMMERCE_TEST_UNUSED_KEY", webhookSecretEnv: envName })).status).toBe(400);
  expect((await f.call(f.keys.admin, "PUT", "/commerce-stripe/config", { stripeKeyEnv: "DATABASE_URL", webhookSecretEnv: envName })).status).toBe(400);
  const own = await put({ stripeKeyEnv: `${other.prefix}SECRET_KEY`, webhookSecretEnv: `${other.prefix}WEBHOOK_SECRET` });
  expect(own.status).toBe(200);
  // Its own prefix cannot reach into a longer one that belongs to another community ("second-x" vs "second-x-y").
  const [nested] = await db.insert(schema.communities).values({ slug: `${other.slug}-y`, name: "Nested" }).returning();
  communityIds.push(nested!.id);
  expect((await put({ stripeKeyEnv: `${other.prefix}Y_SECRET_KEY`, webhookSecretEnv: `${other.prefix}WEBHOOK_SECRET` })).status).toBe(400);

  // A config saved before these rules that names the main community's variables reads as nothing at all.
  await db.update(commerceStripeConfig).set({ stripeKeyEnv: "STRIPE_COMMERCE_TEST_UNUSED_KEY", webhookSecretEnv: envName }).where(eq(commerceStripeConfig.communityId, other.communityId));
  const account = await f.call(other.key, "GET", "/commerce-stripe/account");
  expect(account.json).toMatchObject({ configured: true, keyPresent: false, webhookSecretPresent: false, keySource: null, livemode: null });
  // Its webhook does not verify with the main community's signing secret.
  const event = evt("checkout.session.completed", { id: "cs_test_other", object: "checkout.session", metadata: {} });
  const payload = JSON.stringify(event);
  const signature = await Stripe.webhooks.generateTestHeaderStringAsync({ payload, secret: signingSecret });
  const res = await f.app.fetch(new Request(`${ORIGIN}/api/webhooks/commerce-stripe/${other.communityId}`, { method: "POST", headers: { "stripe-signature": signature }, body: payload }));
  expect(res.status).toBe(503);
  // The main community still verifies with it.
  expect((await f.call(f.keys.admin, "GET", "/commerce-stripe/account")).json).toMatchObject({ webhookSecretPresent: true });
});

test("settings center fallback: Stripe keys come from payments.* settings when the config's variables are unset; the environment wins", async () => {
  const f = await fixture();
  const unsetKey = `STRIPE_COMMERCE_TEST_UNSET_KEY_${crypto.randomUUID().replaceAll("-", "_").toUpperCase()}`;
  const unsetHook = `STRIPE_COMMERCE_TEST_UNSET_HOOK_${crypto.randomUUID().replaceAll("-", "_").toUpperCase()}`;
  const config = await setConfig(db, f.communityId, { stripeKeyEnv: unsetKey, webhookSecretEnv: unsetHook }, f.slug);
  // Another community on the same instance, with its own (unset) variables: the instance's saved keys are not its own.
  const other = await secondCommunity(f);
  const otherConfig = await setConfig(db, other.communityId, { stripeKeyEnv: `${other.prefix}SECRET_KEY`, webhookSecretEnv: `${other.prefix}WEBHOOK_SECRET` }, f.slug);
  const savedSecret = "whsec_saved_in_settings_center_test";
  const keys = ["payments.stripeSecretKey", "payments.stripeWebhookSecret"];
  // Instance settings are shared: skip when the environment already sets these (it would win anyway), and clean up.
  if (process.env.STRIPE_SECRET_KEY || process.env.STRIPE_WEBHOOK_SECRET) return;
  if ((await db.select().from(schema.instanceSettings).where(inArray(schema.instanceSettings.key, keys))).length) return;
  await db.insert(schema.instanceSettings).values([
    { key: keys[0]!, value: "rk_test_saved_in_settings_center", encrypted: false },
    { key: keys[1]!, value: savedSecret, encrypted: false },
  ]);
  settingsFor(db).invalidate();
  try {
    expect(await stripeSecretKey(db, config, f.slug)).toBe("rk_test_saved_in_settings_center");
    expect(await stripeWebhookSecret(db, config, f.slug)).toBe(savedSecret);
    expect(await stripeSecretKey(db, otherConfig, f.slug)).toBeUndefined();
    expect(await stripeWebhookSecret(db, otherConfig, f.slug)).toBeUndefined();
    const otherAccount = await f.call(other.key, "GET", "/commerce-stripe/account");
    expect(otherAccount.json).toMatchObject({ configured: true, keyPresent: false, webhookSecretPresent: false, keySource: null, livemode: null });
    const account = await f.call(f.keys.admin, "GET", "/commerce-stripe/account");
    expect(account.json).toMatchObject({ keyPresent: true, restrictedKey: true, livemode: false, webhookSecretPresent: true });
    expect(JSON.stringify(account.json)).not.toContain(savedSecret);
    // Webhooks verify with the saved secret.
    const s = await memberPays(f, f.keys.member, f.member.email!);
    expect((await f.send(completed(s), savedSecret)).status).toBe(200);
    expect((await enrollment(f, f.member.id))?.source).toBe("purchase");
    // Once the config's variable is set, it wins over the saved setting.
    process.env[unsetHook] = "whsec_env_wins_over_settings";
    expect(await stripeWebhookSecret(db, config, f.slug)).toBe("whsec_env_wins_over_settings");
    expect((await f.send(completed(s), savedSecret)).status).toBe(400);
  } finally {
    delete process.env[unsetHook];
    await db.delete(schema.instanceSettings).where(inArray(schema.instanceSettings.key, keys));
    settingsFor(db).invalidate();
  }
});

test("a session recovered from its metadata alone grants only at the course's price: a $1 session is held for review", async () => {
  const f = await fixture();
  const recovered = (amountTotal: number, extra: Partial<CheckoutSessionSnapshot> = {}): CheckoutSessionSnapshot => {
    const id = `cs_test_recovered_${crypto.randomUUID().replaceAll("-", "")}`;
    return { id, paymentStatus: "paid", status: "complete", paymentIntentId: `pi_${id.slice(-20)}`, clientReferenceId: null, email: `recovered-${id.slice(-8)}@example.test`, name: null, amountTotal, currency: "usd", metadata: { community_id: f.communityId, course_id: f.courseId }, livemode: false, created: Math.floor(Date.now() / 1000), ...extra };
  };
  const cheap = recovered(100);
  expect((await f.send(completed(cheap))).json).toMatchObject({ status: "needs_review" });
  expect(await orderOf(cheap.id)).toMatchObject({ status: "needs_review", reviewReason: "amount_mismatch", actorId: null });
  // No account, member or grant for its email, and no purchase recorded.
  expect(await db.select().from(schema.users).where(eq(schema.users.email, cheap.email!))).toHaveLength(0);
  expect(await db.select().from(schema.actors).where(and(eq(schema.actors.communityId, f.communityId), eq(schema.actors.email, cheap.email!)))).toHaveLength(0);
  expect(await outbox(f, "course.purchased")).toHaveLength(0);
  // Retrying does not grant it either (grant it by hand if it was meant).
  const retried = await f.call(f.keys.admin, "POST", `/commerce-stripe/orders/${(await orderOf(cheap.id)).id}/retry`);
  expect(retried.json).toMatchObject({ status: "needs_review", reviewReason: "amount_mismatch" });
  // Another currency at the same number: held too.
  const otherCurrency = recovered(4900, { currency: "jpy" });
  expect((await f.send(completed(otherCurrency))).json).toMatchObject({ status: "needs_review" });
  // The full price, part of it as a promotion code: granted.
  const full = recovered(3900, { amountDiscount: 1000 });
  expect((await f.send(completed(full))).json).toMatchObject({ status: "paid" });
  const order = await orderOf(full.id);
  expect(order.stripePriceId).toBeTruthy();
  expect((await enrollment(f, order.actorId!))?.source).toBe("purchase");
});

test("reconcile grants what a lost webhook missed, once", async () => {
  const f = await fixture();
  await memberPays(f, f.keys.member, f.member.email!);
  const first = await f.call(f.keys.admin, "POST", "/commerce-stripe/reconcile", { days: 3 });
  expect(first.json).toEqual({ checked: 1, fulfilled: 1 });
  expect((await enrollment(f, f.member.id))?.source).toBe("purchase");
  expect((await f.call(f.keys.admin, "POST", "/commerce-stripe/reconcile", { days: 3 })).json).toEqual({ checked: 1, fulfilled: 0 });
  expect(await outbox(f, "course.purchased")).toHaveLength(1);
  // A payment refunded (or disputed) in Stripe whose webhook was lost is applied, never granted.
  const other = await memberPays(f, f.keys.other, f.other.email!);
  f.stripe.charges.set(other.paymentIntentId!, { amount: 4900, amountRefunded: 4900, refunded: true, disputed: false, receiptUrl: null });
  expect((await f.call(f.keys.admin, "POST", "/commerce-stripe/reconcile", { days: 3 })).json).toEqual({ checked: 2, fulfilled: 0 });
  expect(await enrollment(f, f.other.id)).toBeNull();
  expect((await orderOf(other.id)).status).toBe("refunded");
  f.stripe.charges.set(f.stripe.pay([...f.stripe.sessions.values()].find((s) => s.clientReferenceId === f.member.id)!.id, f.member.email!).paymentIntentId!, { amount: 4900, amountRefunded: 0, refunded: false, disputed: true, receiptUrl: null });
  await f.call(f.keys.admin, "POST", "/commerce-stripe/reconcile", { days: 3 });
  expect(await enrollment(f, f.member.id)).toBeNull();
});

test("switching to a live key takes back what test purchases gave, through the worker's sweep; a test key never takes live access", async () => {
  const f = await fixture();
  const keyEnv = `${envPrefixFor(f.slug)}SECRET_KEY`;
  await setConfig(db, f.communityId, { stripeKeyEnv: keyEnv, webhookSecretEnv: envName }, f.slug);
  process.env[keyEnv] = "rk_test_cutover";
  try {
    const s = await memberPays(f, f.keys.member, f.member.email!);
    expect((await f.send(completed(s))).json.status).toBe("paid");
    expect((await enrollment(f, f.member.id))?.source).toBe("purchase");
    // A live order, granted while the live key was set.
    await db.insert(commerceStripeOrders).values({ communityId: f.communityId, courseId: f.courseId, courseName: "Paid course", actorId: f.other.id, checkoutSessionId: `cs_live_${crypto.randomUUID()}`, amount: 4900, currency: "usd", status: "paid", livemode: true });
    await db.insert(schema.courseEnrollments).values({ courseId: f.courseId, actorId: f.other.id, source: "purchase" });

    await sweepSubscriptions(db, f.stripe.client);
    expect((await enrollment(f, f.member.id))?.source).toBe("purchase");
    expect((await enrollment(f, f.other.id))?.source).toBe("purchase");

    process.env[keyEnv] = fakeLiveKey("cutover");
    await sweepSubscriptions(db, f.stripe.client);
    expect(await enrollment(f, f.member.id)).toBeNull();
    expect((await enrollment(f, f.other.id))?.source).toBe("purchase");
    expect((await f.call(f.keys.member, "GET", `/course-lessons/${f.paidLessonId}`)).status).toBe(403);
  } finally {
    delete process.env[keyEnv];
  }
});

test("a test-mode completion on a live deployment is held for review before any account is made, and announces nothing", async () => {
  const f = await fixture();
  const keyEnv = `${envPrefixFor(f.slug)}SECRET_KEY`;
  await setConfig(db, f.communityId, { stripeKeyEnv: keyEnv, webhookSecretEnv: envName }, f.slug);
  process.env[keyEnv] = fakeLiveKey("wrongmode");
  try {
    const email = `guest-${crypto.randomUUID()}@example.test`;
    const started = await f.pub("POST", "/commerce-stripe/checkout", { slug: f.courseSlug, email }, { "x-terminus-client-ip": "203.0.113.77" });
    expect(started.status).toBe(200);
    const session = [...f.stripe.sessions.values()].find((x) => x.metadata.order_id === started.json.orderId)!;
    f.stripe.pay(session.id, email);
    expect((await f.send(completed(session))).json.status).toBe("needs_review");
    expect(await orderOf(session.id)).toMatchObject({ status: "needs_review", reviewReason: "mode_mismatch", accountCreated: false });
    expect(await db.select().from(schema.users).where(eq(schema.users.email, email))).toHaveLength(0);
    expect(await outbox(f, "purchase.completed")).toHaveLength(0);
    expect(await outbox(f, "course.purchased")).toHaveLength(0);
    expect(await notices(f.admin.id, "order.needs_review")).toHaveLength(0);
    expect((await f.pub("GET", `/commerce-stripe/orders/${session.id}`)).json.claimable).toBe(false);
    // Retrying it under the live key keeps it held and still makes no account.
    const order = await orderOf(session.id);
    expect((await f.call(f.keys.admin, "POST", `/commerce-stripe/orders/${order.id}/retry`)).json.status).toBe("needs_review");
    expect(await db.select().from(schema.users).where(eq(schema.users.email, email))).toHaveLength(0);
  } finally {
    delete process.env[keyEnv];
  }
});

test("a payment that completes after the buyer deleted their account is held: no email written back, no access, no purchase event", async () => {
  const f = await fixture();
  const s = await memberPays(f, f.keys.member, f.member.email!);
  const email = f.member.email!;
  const userId = crypto.randomUUID();
  await db.insert(schema.users).values({ id: userId, name: "Member", email, emailVerified: true });
  await db.update(schema.actors).set({ userId }).where(eq(schema.actors.id, f.member.id));
  await deleteMyAccount({ db, session: { user: { id: userId, email } }, viewer: { id: f.member.id, kind: "human", communityId: f.communityId } } as unknown as Ctx, { confirmEmail: email });
  await drainOutboxUntilEmpty(db, composeEventHandlers([createCommerceStripeModule(f.stripe.client)]));
  expect((await orderOf(s.id)).email).toBeNull();

  expect((await f.send(evt("checkout.session.async_payment_succeeded", sessionObject(s)))).json.status).toBe("needs_review");
  expect(await orderOf(s.id)).toMatchObject({ status: "needs_review", reviewReason: "account_deleted", email: null, actorId: f.member.id });
  expect(await enrollment(f, f.member.id)).toBeNull();
  expect(await outbox(f, "purchase.completed")).toHaveLength(0);
  expect(await db.select().from(schema.users).where(eq(schema.users.email, email))).toHaveLength(0);
});

test("reconcile also fulfils a session that needed no payment (a 100%-off promotion code)", async () => {
  const f = await fixture();
  const s = await memberPays(f, f.keys.member, f.member.email!);
  Object.assign(s, { paymentStatus: "no_payment_required", paymentIntentId: null, amountTotal: 0, amountDiscount: 4900 });
  expect((await f.call(f.keys.admin, "POST", "/commerce-stripe/reconcile", { days: 3 })).json).toEqual({ checked: 1, fulfilled: 1 });
  expect((await enrollment(f, f.member.id))?.source).toBe("purchase");
});

test("the orders CSV writes zero-decimal currencies as they are, not divided by 100", async () => {
  const f = await fixture();
  await db.insert(commerceStripeOrders).values({ communityId: f.communityId, courseId: f.courseId, courseName: "Paid course", checkoutSessionId: `cs_jpy_${crypto.randomUUID()}`, amount: 5000, amountRefunded: 1000, currency: "jpy", status: "partially_refunded" });
  const csv = (await f.call(f.keys.admin, "GET", "/commerce-stripe/orders/export")).json.csv as string;
  const line = csv.split("\r\n").find((l) => l.includes('"jpy"'))!;
  expect(line).toContain('"5000","1000","jpy"');
});

test("a checkout slot is counted in its own window and never removes another address's slots", async () => {
  const key = `rate-${crypto.randomUUID()}`;
  const other = `rate-${crypto.randomUUID()}`;
  await db.insert(commerceStripeCheckoutAttempts).values({ key: other, createdAt: new Date(Date.now() - 15 * 60_000) });
  await reserveCheckout(db, key, { max: 5, windowMs: 10 * 60_000 });
  expect(await db.select().from(commerceStripeCheckoutAttempts).where(eq(commerceStripeCheckoutAttempts.key, other))).toHaveLength(1);
  await expect(reserveCheckout(db, other, { max: 1, windowMs: 30 * 60_000 })).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  // The worker's sweep clears slots past every window.
  await db.insert(commerceStripeCheckoutAttempts).values({ key: other, createdAt: new Date(Date.now() - 3 * 60 * 60_000) });
  await sweepSubscriptions(db);
  expect((await db.select().from(commerceStripeCheckoutAttempts).where(eq(commerceStripeCheckoutAttempts.key, other))).map((r) => Date.now() - r.createdAt.getTime() < 60 * 60_000)).toEqual([true]);
  await db.delete(commerceStripeCheckoutAttempts).where(inArray(commerceStripeCheckoutAttempts.key, [key, other]));
});

test("a malformed percent-encoding in a public path is a 404, not a server error", async () => {
  const f = await fixture();
  expect((await f.pub("GET", "/commerce-stripe/orders/%ZZ")).status).toBe(404);
  expect((await f.pub("POST", "/commerce-stripe/orders/%E0%A4%A/claim", { claim: "x" })).status).toBe(404);
  expect((await f.pub("GET", "/commerce-stripe/groups/%ZZ")).status).toBe(404);
});

test("with a live key, a member's purchase history leaves out test-mode orders", async () => {
  const f = await fixture();
  const keyEnv = `${envPrefixFor(f.slug)}SECRET_KEY`;
  await setConfig(db, f.communityId, { stripeKeyEnv: keyEnv, webhookSecretEnv: envName }, f.slug);
  process.env[keyEnv] = "rk_test_history";
  try {
    const s = await memberPays(f, f.keys.member, f.member.email!);
    await f.send(completed(s));
    expect((await f.call(f.keys.member, "GET", "/commerce-stripe/purchases")).json.items).toHaveLength(1);
    process.env[keyEnv] = fakeLiveKey("history");
    expect((await f.call(f.keys.member, "GET", "/commerce-stripe/purchases")).json.items).toEqual([]);
  } finally {
    delete process.env[keyEnv];
  }
});

test("Apple private relay email is omitted from Stripe checkout and Customer creation (#54)", async () => {
  const f = await fixture();
  const relayEmail = `hidden-${crypto.randomUUID().slice(0, 8)}@privaterelay.appleid.com`;
  await db.update(schema.actors).set({ email: relayEmail }).where(eq(schema.actors.id, f.member.id));

  // One-time checkout: Stripe receives no customerEmail, order still belongs to the signed-in member.
  const oneTime = await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { courseId: f.courseId });
  expect(oneTime.status).toBe(200);
  const oneTimeCall = f.stripe.calls.findLast((c) => c.method === "createCheckoutSession")!.input as { customerEmail?: string; clientReferenceId?: string };
  expect(oneTimeCall.customerEmail).toBeUndefined();
  expect(oneTimeCall.clientReferenceId).toBe(f.member.id);

  // Subscription checkout: Customer is created without email and with a stable actorId-only idempotency key.
  const plan = await f.call(f.keys.admin, "PUT", "/commerce-stripe/plans", { courseId: f.courseId, interval: "month", amount: 1900 });
  expect(plan.status).toBe(200);
  const sub = await f.call(f.keys.member, "POST", "/commerce-stripe/checkout", { courseId: f.courseId, planId: plan.json.id });
  expect(sub.status).toBe(200);
  const customerCall = f.stripe.calls.findLast((c) => c.method === "createCustomer")!.input as { email?: string; idempotencyKey?: string };
  expect(customerCall.email).toBeUndefined();
  expect(customerCall.idempotencyKey).toBe(`terminus-customer-${f.member.id}`);
  const subSessionCall = f.stripe.calls.findLast((c) => c.method === "createCheckoutSession")!.input as { customerEmail?: string; customerId?: string; clientReferenceId?: string };
  expect(subSessionCall.customerEmail).toBeUndefined();
  expect(subSessionCall.customerId).toBeDefined();
  expect(subSessionCall.clientReferenceId).toBe(f.member.id);
});
