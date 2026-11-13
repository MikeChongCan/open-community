import { afterAll, expect, mock, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import Stripe from "stripe";
import { createApp } from "@terminus/api/app";
import { addToAccessGroup, issueApiKey, removeFromAccessGroup } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createPaywallStripeModule } from "./index";
import type { SubscriptionSnapshot } from "./entitlement";
import type { StripeReadonlyClient } from "./stripe";
import { getConfig, processEvent, runBackfill, setConfig, setMappings } from "./service";
import { paywallStripeIssues, paywallStripeSubscriptions } from "./schema";

// Apply core + module migrations first; see README. No Stripe network calls are made.
const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const communityIds: string[] = [];
const signingSecret = "whsec_local_paywall_test_only";
const envName = `PAYWALL_TEST_WEBHOOK_${crypto.randomUUID().replaceAll("-", "_")}`;
process.env[envName] = signingSecret;

afterAll(async () => {
  for (const id of communityIds) await db.delete(schema.communities).where(eq(schema.communities.id, id));
  delete process.env[envName];
  await db.$client.end();
});

function snapshot(id: string, email: string | null, priceIds: string[], status = "active"): SubscriptionSnapshot {
  return { subscriptionId: id, customerId: `cus_${id}`, email, priceIds, status, currentPeriodEnd: 2_000_000_000, canceled: status === "canceled", lastEventCreated: 0 };
}

function mockClient(items: SubscriptionSnapshot[]): StripeReadonlyClient {
  return {
    async *listSubscriptions() { yield* items; },
    async retrieveSubscription(id) {
      const found = items.find((s) => s.subscriptionId === id);
      if (!found) throw new Error("Unexpected mock subscription retrieve");
      return found;
    },
    async retrieveCustomerEmail(id) { return items.find((s) => s.customerId === id)?.email ?? null; },
  };
}

async function fixture() {
  const slug = `paywall-${crypto.randomUUID()}`;
  const [community] = await db.insert(schema.communities).values({ slug, name: "Paywall test" }).returning();
  const communityId = community!.id;
  communityIds.push(communityId);
  const [admin, member, imported] = await db.insert(schema.actors).values([
    { communityId, kind: "human", role: "admin", handle: "admin", displayName: "Admin", email: "admin@example.test" },
    { communityId, kind: "human", handle: "member", displayName: "Member", email: "member@example.test" },
    { communityId, kind: "human", handle: "imported", displayName: "Unclaimed", email: "  Imported@Example.Test  " },
  ]).returning();
  const groups = await db.insert(schema.accessGroups).values(
    ["paid", "second", "manual", "default", "invite", "import"].map((name) => ({ communityId, name })),
  ).returning();
  const byName = Object.fromEntries(groups.map((g) => [g.name, g.id]));
  await setConfig(db, communityId, { stripeKeyEnv: "PAYWALL_TEST_RESTRICTED_KEY", webhookSecretEnv: envName });
  const keys = {
    admin: await issueApiKey(db, { actorId: admin!.id, name: "admin", scopes: { actions: ["*"] } }),
    member: await issueApiKey(db, { actorId: member!.id, name: "member", scopes: { actions: ["*"] } }),
    limited: await issueApiKey(db, { actorId: admin!.id, name: "limited", scopes: { actions: ["paywall-stripe.read"] } }),
  };
  return { communityId, admin: admin!, member: member!, imported: imported!, groups: byName, keys };
}

async function grants(actorId: string) {
  return db.select().from(schema.accessGroupMembers).where(eq(schema.accessGroupMembers.actorId, actorId));
}

function subscriptionEvent(s: SubscriptionSnapshot, created: number, type = "customer.subscription.updated"): Stripe.Event {
  return { id: `evt_${crypto.randomUUID()}`, object: "event", created, type, data: { object: {
    id: s.subscriptionId, object: "subscription", customer: { id: s.customerId, object: "customer", email: s.email },
    status: s.status, current_period_end: s.currentPeriodEnd,
    items: { data: s.priceIds.map((id) => ({ price: { id }, current_period_end: s.currentPeriodEnd })), has_more: false },
  } } } as unknown as Stripe.Event;
}

test("mocked backfill matches normalized unclaimed emails, records issues and preserves every other grant source", async () => {
  const f = await fixture();
  for (const source of ["manual", "default", "invite", "import"] as const) {
    await addToAccessGroup(db, { actorId: f.imported.id, accessGroupId: f.groups[source]!, source });
  }
  await setMappings(db, f.communityId, [{ priceId: "price_paid", accessGroupIds: Object.values(f.groups) }]);
  const items = [
    snapshot("sub_matched", "imported@example.test", ["price_paid", "price_unknown"]),
    snapshot("sub_unmatched", "missing@example.test", ["price_paid"]),
    snapshot("sub_no_email", null, ["price_paid"]),
  ];
  const result = await runBackfill(db, f.communityId, mockClient(items));
  expect(result.subscriptions).toBe(3);
  const rows = await grants(f.imported.id);
  expect(rows).toHaveLength(6);
  for (const source of ["manual", "default", "invite", "import"] as const) expect(rows.find((g) => g.accessGroupId === f.groups[source])?.source).toBe(source);
  expect(rows.find((g) => g.accessGroupId === f.groups.paid)?.source).toBe("paywall");
  const issues = await db.select().from(paywallStripeIssues).where(eq(paywallStripeIssues.communityId, f.communityId));
  expect(issues.some((i) => i.subscriptionId === "sub_matched" && i.priceId === "price_unknown")).toBe(true);
  expect(issues.some((i) => i.subscriptionId === "sub_unmatched")).toBe(true);
  expect(issues.some((i) => i.subscriptionId === "sub_no_email")).toBe(true);
  expect((await getConfig(db, f.communityId))?.lastBackfillAt).toBeInstanceOf(Date);
  // A later all-canceled scan must leave the manual/default/invite/import grants intact.
  await runBackfill(db, f.communityId, mockClient(items.map((s) => ({ ...s, status: "canceled", canceled: true }))));
  const remaining = await grants(f.imported.id);
  expect(remaining).toHaveLength(4);
  expect(remaining.map((r) => r.source).sort()).toEqual(["default", "import", "invite", "manual"]);
});

test("webhook ordering, multiple subscriptions and terminal cancellation are enforced in the database", async () => {
  const f = await fixture();
  await setMappings(db, f.communityId, [{ priceId: "price_paid", accessGroupIds: [f.groups.paid!] }]);
  const a = snapshot("sub_old", f.member.email, ["price_paid"]);
  const b = snapshot("sub_new", f.member.email, ["price_paid"], "past_due");
  const client = mockClient([a, b]);
  await processEvent(db, f.communityId, subscriptionEvent(a, 100), client);
  await processEvent(db, f.communityId, subscriptionEvent(b, 200), client);
  await processEvent(db, f.communityId, subscriptionEvent({ ...a, status: "canceled", canceled: true }, 300, "customer.subscription.deleted"), client);
  await processEvent(db, f.communityId, subscriptionEvent({ ...b, status: "unpaid" }, 199), client);
  expect(await grants(f.member.id)).toHaveLength(1);
  await processEvent(db, f.communityId, subscriptionEvent(a, 400), client);
  const [old] = await db.select().from(paywallStripeSubscriptions).where(and(eq(paywallStripeSubscriptions.communityId, f.communityId), eq(paywallStripeSubscriptions.subscriptionId, a.subscriptionId)));
  expect(old?.canceled).toBe(true);
  await processEvent(db, f.communityId, subscriptionEvent({ ...b, status: "unpaid" }, 500), client);
  expect(await grants(f.member.id)).toHaveLength(0);
});

test("same-second created and updated events retrieve current truth and grant the member", async () => {
  const f = await fixture();
  await setMappings(db, f.communityId, [{ priceId: "price_paid", accessGroupIds: [f.groups.paid!] }]);
  const incomplete = snapshot("sub_same_second", f.member.email, ["price_paid"], "incomplete");
  const active = { ...incomplete, status: "active" };
  const client = mockClient([active]);
  const retrieve = mock(client.retrieveSubscription);
  client.retrieveSubscription = retrieve;

  await processEvent(db, f.communityId, subscriptionEvent(incomplete, 100, "customer.subscription.created"), client);
  expect(await grants(f.member.id)).toHaveLength(0);
  expect(retrieve).not.toHaveBeenCalled();
  expect(await processEvent(db, f.communityId, subscriptionEvent(active, 100), client)).toEqual({ ignored: false });
  expect(retrieve).toHaveBeenCalledTimes(1);
  expect(retrieve).toHaveBeenCalledWith(active.subscriptionId);
  expect((await grants(f.member.id)).map((g) => ({ accessGroupId: g.accessGroupId, source: g.source })))
    .toEqual([{ accessGroupId: f.groups.paid!, source: "paywall" }]);
  const [stored] = await db.select().from(paywallStripeSubscriptions)
    .where(and(eq(paywallStripeSubscriptions.communityId, f.communityId), eq(paywallStripeSubscriptions.subscriptionId, active.subscriptionId)));
  expect(stored?.status).toBe("active");
  expect(stored?.lastEventCreated).toBe(100);
});

test("same-second updates use retrieved state; deletion overrides it and stays terminal", async () => {
  const f = await fixture();
  await setMappings(db, f.communityId, [{ priceId: "price_paid", accessGroupIds: [f.groups.paid!] }]);
  const active = snapshot("sub_tie_truth", f.member.email, ["price_paid"]);
  const current = { ...active, status: "unpaid" };
  const client = mockClient([current]);
  const retrieve = mock(client.retrieveSubscription);
  client.retrieveSubscription = retrieve;

  await processEvent(db, f.communityId, subscriptionEvent(active, 100), client);
  expect(await grants(f.member.id)).toHaveLength(1);
  await processEvent(db, f.communityId, subscriptionEvent(active, 100), client);
  expect(await grants(f.member.id)).toHaveLength(0);
  current.status = "active";
  await processEvent(db, f.communityId, subscriptionEvent(active, 100, "customer.subscription.deleted"), client);
  expect(retrieve).toHaveBeenCalledTimes(2);
  expect(await grants(f.member.id)).toHaveLength(0);
  expect(await processEvent(db, f.communityId, subscriptionEvent(active, 100), client)).toEqual({ ignored: true });
  expect(await processEvent(db, f.communityId, subscriptionEvent(active, 101), client)).toEqual({ ignored: true });
  expect(retrieve).toHaveBeenCalledTimes(2);
  expect(await grants(f.member.id)).toHaveLength(0);
  const [stored] = await db.select().from(paywallStripeSubscriptions)
    .where(and(eq(paywallStripeSubscriptions.communityId, f.communityId), eq(paywallStripeSubscriptions.subscriptionId, active.subscriptionId)));
  expect(stored?.canceled).toBe(true);
  expect(stored?.status).toBe("canceled");
});

test("source-conditional removal cannot delete a non-paywall grant or its space membership", async () => {
  const f = await fixture();
  const [space] = await db.insert(schema.spaces).values({ communityId: f.communityId, type: "posts", slug: "paid", name: "Paid", visibility: "secret" }).returning();
  await db.insert(schema.accessGroupSpaces).values({ accessGroupId: f.groups.paid!, spaceId: space!.id });
  await addToAccessGroup(db, { accessGroupId: f.groups.paid!, actorId: f.member.id, source: "manual" });
  expect(await removeFromAccessGroup(db, { accessGroupId: f.groups.paid!, actorId: f.member.id, source: "paywall" })).toEqual({ removedSpaceIds: [] });
  expect(await grants(f.member.id)).toHaveLength(1);
  expect(await db.select().from(schema.spaceMembers).where(eq(schema.spaceMembers.actorId, f.member.id))).toHaveLength(1);
});

test("admin API and MCP expose the module; members and insufficient scopes are rejected", async () => {
  const f = await fixture();
  const app = createApp(db, [createPaywallStripeModule(mockClient([]))]);
  const call = (key: string, path: string, method = "GET", body?: unknown) => app.fetch(new Request(`http://test/api/v1/paywall-stripe/${path}`, {
    method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  expect((await call(f.keys.member, "status")).status).toBe(403);
  expect((await call(f.keys.limited, "backfill", "POST")).status).toBe(403);
  expect((await call(f.keys.admin, "status")).status).toBe(200);
  expect(await (await call(f.keys.admin, "config")).json()).toEqual({ config: { stripeKeyEnv: "PAYWALL_TEST_RESTRICTED_KEY", webhookSecretEnv: envName } });
  expect((await call(f.keys.admin, "config", "PUT", { stripeKeyEnv: "rk_test_do_not_store_a_key", webhookSecretEnv: "whsec_do_not_store_a_secret" })).status).toBe(400);
  expect((await call(f.keys.admin, "backfill", "POST")).status).toBe(200);
  const response = await app.fetch(new Request("http://test/mcp", { method: "POST", headers: { authorization: `Bearer ${f.keys.admin}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) }));
  const names = ((await response.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
  expect(names).toContain("paywall-stripe_status");
  expect(names).toContain("paywall-stripe_backfill");
  expect(names).toContain("paywall-stripe_issues");
});

test("public webhook verifies the exact raw body and per-community signing secret", async () => {
  const f = await fixture();
  await setMappings(db, f.communityId, [{ priceId: "price_paid", accessGroupIds: [f.groups.paid!] }]);
  const s = snapshot("sub_signed", f.member.email, ["price_paid"]);
  const app = createApp(db, [createPaywallStripeModule(mockClient([s]))]);
  const payload = JSON.stringify(subscriptionEvent(s, Math.floor(Date.now() / 1000)));
  const signature = await Stripe.webhooks.generateTestHeaderStringAsync({ payload, secret: signingSecret });
  const wrongSignature = await Stripe.webhooks.generateTestHeaderStringAsync({ payload, secret: "whsec_another_endpoint" });
  const call = (body: string, sig?: string) => app.fetch(new Request(`http://test/api/webhooks/paywall-stripe/${f.communityId}`, { method: "POST", headers: sig ? { "stripe-signature": sig } : {}, body }));
  expect((await call(payload)).status).toBe(400);
  expect((await call(payload, wrongSignature)).status).toBe(400);
  expect((await call(`${payload} `, signature)).status).toBe(400);
  expect(await grants(f.member.id)).toHaveLength(0);
  expect((await call(payload, signature)).status).toBe(200);
  expect(await grants(f.member.id)).toHaveLength(1);
  expect((await call(payload, signature)).status).toBe(200);
  expect(await grants(f.member.id)).toHaveLength(1);
});

test("invoice events read the referenced subscription without inferring access from payment outcome", async () => {
  const f = await fixture();
  await setMappings(db, f.communityId, [{ priceId: "price_paid", accessGroupIds: [f.groups.paid!] }]);
  const s = snapshot("sub_invoice", f.member.email, ["price_paid"], "past_due");
  const invoice = (type: string, created: number, modern: boolean) => ({ id: `evt_invoice_${created}`, created, type, data: { object: modern ? { parent: { subscription_details: { subscription: s.subscriptionId } } } : { subscription: s.subscriptionId } } }) as unknown as Stripe.Event;
  await processEvent(db, f.communityId, invoice("invoice.payment_failed", 100, true), mockClient([s]));
  expect(await grants(f.member.id)).toHaveLength(1);
  await processEvent(db, f.communityId, invoice("invoice.paid", 200, false), mockClient([{ ...s, status: "unpaid" }]));
  expect(await grants(f.member.id)).toHaveLength(0);
});

test("failed scans do not partially revoke existing access", async () => {
  const f = await fixture();
  await setMappings(db, f.communityId, [{ priceId: "price_paid", accessGroupIds: [f.groups.paid!] }]);
  const a = snapshot("sub_scan_a", f.member.email, ["price_paid"]);
  await runBackfill(db, f.communityId, mockClient([a]));
  const failing = { ...mockClient([]), async *listSubscriptions() { yield { ...a, status: "unpaid" }; throw new Error("mock pagination failure"); } };
  await expect(runBackfill(db, f.communityId, failing)).rejects.toThrow();
  expect(await grants(f.member.id)).toHaveLength(1);
});

test("mappings cannot target another community and mapping replacement reconciles existing grants", async () => {
  const f = await fixture();
  const other = await fixture();
  await expect(setMappings(db, f.communityId, [{ priceId: "price_other", accessGroupIds: [other.groups.paid!] }])).rejects.toThrow();
  await setMappings(db, f.communityId, [{ priceId: "price_paid", accessGroupIds: [f.groups.paid!] }]);
  await runBackfill(db, f.communityId, mockClient([snapshot("sub_mapping", f.member.email, ["price_paid"])]));
  await setMappings(db, f.communityId, [{ priceId: "price_paid", accessGroupIds: [f.groups.second!] }]);
  expect((await grants(f.member.id)).map((g) => g.accessGroupId)).toEqual([f.groups.second!]);
});

test("a newer webhook wins over an in-flight backfill, including a price cutover", async () => {
  const f = await fixture();
  await setMappings(db, f.communityId, [
    { priceId: "price_paid", accessGroupIds: [f.groups.paid!] },
    { priceId: "price_second", accessGroupIds: [f.groups.second!] },
  ]);
  const old = snapshot("sub_racing", f.member.email, ["price_paid"], "unpaid");
  const newer = { ...old, status: "active", priceIds: ["price_second"] };
  const reader = {
    ...mockClient([old]),
    async *listSubscriptions() {
      yield old;
      await processEvent(db, f.communityId, subscriptionEvent(newer, Math.floor(Date.now() / 1000) + 10), mockClient([newer]));
    },
  };
  await runBackfill(db, f.communityId, reader);
  expect((await grants(f.member.id)).map((g) => g.accessGroupId)).toEqual([f.groups.second!]);
});

test("ambiguous normalized emails are never guessed; corrected emails and mappings resolve issues", async () => {
  const f = await fixture();
  const [duplicate] = await db.insert(schema.actors).values({
    communityId: f.communityId, kind: "human", handle: "duplicate", displayName: "Duplicate", email: "MEMBER@example.test",
  }).returning();
  await setMappings(db, f.communityId, [{ priceId: "price_paid", accessGroupIds: [f.groups.paid!] }]);
  await runBackfill(db, f.communityId, mockClient([snapshot("sub_ambiguous", " Member@example.test ", ["price_unmapped"])]));
  expect(await grants(f.member.id)).toHaveLength(0);
  expect(await grants(duplicate!.id)).toHaveLength(0);
  const openIssues = () => db.select().from(paywallStripeIssues).where(and(eq(paywallStripeIssues.communityId, f.communityId), eq(paywallStripeIssues.subscriptionId, "sub_ambiguous")));
  expect((await openIssues()).filter((i) => i.resolvedAt === null).map((i) => i.kind).sort()).toEqual(["ambiguous_email", "unknown_price"]);
  await db.update(schema.actors).set({ email: "different@example.test" }).where(eq(schema.actors.id, duplicate!.id));
  await setMappings(db, f.communityId, [{ priceId: "price_unmapped", accessGroupIds: [f.groups.paid!] }]);
  expect((await grants(f.member.id)).map((g) => g.accessGroupId)).toEqual([f.groups.paid!]);
  expect((await openIssues()).every((i) => i.resolvedAt !== null)).toBe(true);
});

test("concurrent subscription events preserve the member's complete union", async () => {
  const f = await fixture();
  await setMappings(db, f.communityId, [
    { priceId: "price_paid", accessGroupIds: [f.groups.paid!] },
    { priceId: "price_second", accessGroupIds: [f.groups.second!] },
  ]);
  const a = snapshot("sub_concurrent_a", f.member.email, ["price_paid"]);
  const b = snapshot("sub_concurrent_b", f.member.email, ["price_second"]);
  const client = mockClient([a, b]);
  await Promise.all([processEvent(db, f.communityId, subscriptionEvent(a, 100), client), processEvent(db, f.communityId, subscriptionEvent(b, 100), client)]);
  expect((await grants(f.member.id)).map((g) => g.accessGroupId).sort()).toEqual([f.groups.paid!, f.groups.second!].sort());
  await processEvent(db, f.communityId, subscriptionEvent({ ...a, status: "canceled", canceled: true }, 200, "customer.subscription.deleted"), client);
  expect((await grants(f.member.id)).map((g) => g.accessGroupId)).toEqual([f.groups.second!]);
});
