import { and, asc, count, eq, inArray, isNull, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { z } from "zod";
import { addToAccessGroup, DomainError, removeFromAccessGroup } from "@terminus/core";
import { schema as core, type Conn, type Db } from "@terminus/db";
import { acceptSnapshot, computeEntitlements, type SubscriptionSnapshot } from "./entitlement";
import { createStripeClient, normalizeSubscription, type StripeReadonlyClient } from "./stripe";
import { paywallStripeConfig, paywallStripeIssues, paywallStripeMappings, paywallStripeSubscriptions } from "./schema";

const EnvName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(128)
  .refine((name) => !/^(?:[sr]k_(?:test|live)_|whsec_)/i.test(name));
const MappingInput = z.array(z.object({
  priceId: z.string().trim().regex(/^price_[A-Za-z0-9_]+$/),
  accessGroupIds: z.array(z.uuid()),
})).max(1000);
type Mapping = typeof paywallStripeMappings.$inferSelect;
type StoredSubscription = typeof paywallStripeSubscriptions.$inferSelect;
type Issue = Pick<typeof paywallStripeIssues.$inferInsert, "subscriptionId" | "kind" | "email" | "priceId">;

/** This lock also covers communities without a config row (for injected clients). */
async function withCommunityLock<T>(db: Db, communityId: string, run: (tx: Conn) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('terminus.paywall-stripe'), hashtext(${communityId}))`);
    return run(tx);
  });
}

export async function getConfig(db: Conn, communityId: string) {
  const [config] = await db.select().from(paywallStripeConfig).where(eq(paywallStripeConfig.communityId, communityId));
  return config ?? null;
}

export async function setConfig(db: Db, communityId: string, input: { stripeKeyEnv: string; webhookSecretEnv: string }) {
  if (!EnvName.safeParse(input.stripeKeyEnv).success || !EnvName.safeParse(input.webhookSecretEnv).success) {
    throw new DomainError("BAD_REQUEST", "Configure environment variable names, not credentials");
  }
  return withCommunityLock(db, communityId, async (tx) => {
    const [config] = await tx.insert(paywallStripeConfig).values({ communityId, stripeKeyEnv: input.stripeKeyEnv, webhookSecretEnv: input.webhookSecretEnv })
      .onConflictDoUpdate({ target: paywallStripeConfig.communityId, set: {
        stripeKeyEnv: input.stripeKeyEnv, webhookSecretEnv: input.webhookSecretEnv,
      } }).returning();
    return config!;
  });
}

export async function getMappings(db: Conn, communityId: string) {
  return db.select().from(paywallStripeMappings).where(eq(paywallStripeMappings.communityId, communityId))
    .orderBy(asc(paywallStripeMappings.priceId), asc(paywallStripeMappings.accessGroupId));
}

export async function setMappings(db: Db, communityId: string, input: { priceId: string; accessGroupIds: string[] }[]) {
  const parsed = MappingInput.safeParse(input);
  if (!parsed.success) throw new DomainError("BAD_REQUEST", "Invalid Stripe price mappings");
  const rows = new Map<string, Mapping>();
  for (const { priceId, accessGroupIds } of parsed.data) {
    for (const accessGroupId of accessGroupIds) rows.set(JSON.stringify([priceId, accessGroupId]), { communityId, priceId, accessGroupId });
  }
  return withCommunityLock(db, communityId, async (tx) => {
    const groupIds = [...new Set([...rows.values()].map((row) => row.accessGroupId))];
    if (groupIds.length) {
      const groups = await tx.select({ id: core.accessGroups.id }).from(core.accessGroups)
        .where(and(eq(core.accessGroups.communityId, communityId), inArray(core.accessGroups.id, groupIds)))
        .orderBy(asc(core.accessGroups.id)).for("share");
      if (groups.length !== groupIds.length) throw new DomainError("BAD_REQUEST", "Every access group must belong to this community");
    }
    await tx.delete(paywallStripeMappings).where(eq(paywallStripeMappings.communityId, communityId));
    const mappings = [...rows.values()];
    for (let offset = 0; offset < mappings.length; offset += 500) {
      await tx.insert(paywallStripeMappings).values(mappings.slice(offset, offset + 500));
    }
    await reconcileCommunity(tx, communityId, mappings);
    return getMappings(tx, communityId);
  });
}

/** Only restricted keys may instantiate the production client; dependency injection needs no secret. */
export async function resolveConfiguredClient(db: Conn, communityId: string): Promise<StripeReadonlyClient> {
  const config = await getConfig(db, communityId);
  if (!config) throw new DomainError("BAD_REQUEST", "Stripe paywall is not configured");
  if (!EnvName.safeParse(config.stripeKeyEnv).success) throw new DomainError("BAD_REQUEST", "Invalid Stripe key environment reference");
  const key = Object.hasOwn(process.env, config.stripeKeyEnv) ? process.env[config.stripeKeyEnv] : undefined;
  if (!key || !/^rk_(?:live|test)_[A-Za-z0-9]+$/.test(key)) {
    throw new DomainError("BAD_REQUEST", "A Stripe restricted key is required");
  }
  try {
    return createStripeClient(key);
  } catch {
    throw new DomainError("BAD_REQUEST", "Unable to configure the Stripe read-only client");
  }
}

/** Do not let SDK/provider errors (which can contain credentials or response bodies) cross the boundary. */
async function stripeRead<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    throw new DomainError("BAD_REQUEST", "Unable to read Stripe subscription data");
  }
}

function normalizeEmail(email: string | null | undefined): string | null {
  return email?.trim().toLowerCase() || null;
}

async function withCustomerEmail(snapshot: SubscriptionSnapshot, client: () => Promise<StripeReadonlyClient>): Promise<SubscriptionSnapshot> {
  const email = normalizeEmail(snapshot.email);
  if (email) return { ...snapshot, email };
  const reader = await client();
  return { ...snapshot, email: normalizeEmail(await stripeRead(() => reader.retrieveCustomerEmail(snapshot.customerId))) };
}

export async function runBackfill(db: Db, communityId: string, client?: StripeReadonlyClient): Promise<{ subscriptions: number; issues: number }> {
  const scanStartedAt = new Date();
  const scanCreated = Math.floor(scanStartedAt.getTime() / 1000);
  const reader = client ?? await resolveConfiguredClient(db, communityId);
  // Buffer the entire scan, including customer reads, before touching snapshots or grants.
  const snapshots = await stripeRead(async () => {
    const found = new Map<string, SubscriptionSnapshot>();
    const emails = new Map<string, string | null>();
    for await (const snapshot of reader.listSubscriptions()) {
      let email = normalizeEmail(snapshot.email);
      if (!email) {
        if (!emails.has(snapshot.customerId)) emails.set(snapshot.customerId, await reader.retrieveCustomerEmail(snapshot.customerId));
        email = normalizeEmail(emails.get(snapshot.customerId));
      }
      const incoming = { ...snapshot, email, lastEventCreated: scanCreated };
      found.set(snapshot.subscriptionId, acceptSnapshot(found.get(snapshot.subscriptionId), incoming));
    }
    return [...found.values()];
  });
  return withCommunityLock(db, communityId, async (tx) => {
    const previous = await tx.select().from(paywallStripeSubscriptions).where(eq(paywallStripeSubscriptions.communityId, communityId));
    const byId = new Map(previous.map((row) => [row.subscriptionId, row]));
    for (const snapshot of snapshots) await storeSnapshot(tx, communityId, byId.get(snapshot.subscriptionId), snapshot);
    await reconcileCommunity(tx, communityId);
    // An older concurrent scan must not move the successful-scan timestamp backwards.
    await tx.update(paywallStripeConfig).set({
      lastBackfillAt: sql`greatest(${paywallStripeConfig.lastBackfillAt}, ${scanStartedAt.toISOString()}::timestamptz)`,
    }).where(eq(paywallStripeConfig.communityId, communityId));
    const [open] = await tx.select({ n: count() }).from(paywallStripeIssues)
      .where(and(eq(paywallStripeIssues.communityId, communityId), isNull(paywallStripeIssues.resolvedAt)));
    return { subscriptions: snapshots.length, issues: open!.n };
  });
}

function snapshotFromSubscription(subscription: Stripe.Subscription, created: number, deleted = false): SubscriptionSnapshot {
  if (!subscription.id || !subscription.customer || !subscription.status || !subscription.items || subscription.items.has_more) {
    throw new DomainError("BAD_REQUEST", "Incomplete Stripe subscription data");
  }
  try {
    const snapshot = normalizeSubscription(subscription);
    return { ...snapshot, lastEventCreated: created, status: deleted ? "canceled" : snapshot.status, canceled: deleted || snapshot.canceled };
  } catch {
    throw new DomainError("BAD_REQUEST", "Incomplete Stripe subscription data");
  }
}

export async function processEvent(db: Db, communityId: string, event: Stripe.Event, client?: StripeReadonlyClient): Promise<{ ignored: boolean }> {
  let reader = client;
  const getClient = async () => reader ??= await resolveConfiguredClient(db, communityId);
  let snapshot: SubscriptionSnapshot;
  if (event.type === "customer.subscription.created" || event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const subscription = event.data.object as Stripe.Subscription;
    if (subscription.items?.has_more) {
      const resolved = await getClient();
      snapshot = { ...await stripeRead(() => resolved.retrieveSubscription(subscription.id)), lastEventCreated: event.created };
      if (event.type === "customer.subscription.deleted") snapshot = { ...snapshot, status: "canceled", canceled: true };
    } else {
      snapshot = snapshotFromSubscription(subscription, event.created, event.type === "customer.subscription.deleted");
    }
  } else if (event.type === "invoice.paid" || event.type === "invoice.payment_failed") {
    const invoice = event.data.object as Stripe.Invoice & { subscription?: string | Stripe.Subscription | null };
    const candidates = [invoice.subscription, invoice.parent?.subscription_details?.subscription];
    const expanded = candidates.find((value): value is Stripe.Subscription => typeof value === "object" && value !== null && "items" in value);
    const subscriptionId = expanded?.id ?? candidates.map((value) => typeof value === "string" ? value : value?.id)
      .find((id) => typeof id === "string" && id.length > 0);
    if (!subscriptionId) return { ignored: true };
    if (expanded && !expanded.items.has_more) {
      snapshot = snapshotFromSubscription(expanded, event.created);
    } else {
      const resolved = await getClient();
      snapshot = { ...await stripeRead(() => resolved.retrieveSubscription(subscriptionId)), lastEventCreated: event.created };
    }
  } else {
    return { ignored: true };
  }
  snapshot = await withCustomerEmail(snapshot, getClient);
  return withCommunityLock(db, communityId, async (tx) => {
    const [previous] = await tx.select().from(paywallStripeSubscriptions)
      .where(and(eq(paywallStripeSubscriptions.communityId, communityId), eq(paywallStripeSubscriptions.subscriptionId, snapshot.subscriptionId)));
    const authoritative = !!previous && !previous.canceled && previous.lastEventCreated === event.created;
    if (authoritative) {
      // Stripe event timestamps have second precision; resolve ties under the community lock.
      const resolved = await getClient();
      snapshot = { ...await stripeRead(() => resolved.retrieveSubscription(snapshot.subscriptionId)), lastEventCreated: event.created };
      if (event.type === "customer.subscription.deleted") snapshot = { ...snapshot, status: "canceled", canceled: true };
      snapshot = await withCustomerEmail(snapshot, getClient);
    }
    const changed = await storeSnapshot(tx, communityId, previous, snapshot, { authoritative });
    if (!changed) return { ignored: true };
    await reconcileCommunity(tx, communityId);
    return { ignored: false };
  });
}

async function storeSnapshot(tx: Conn, communityId: string, previous: StoredSubscription | undefined, incoming: SubscriptionSnapshot, options: { authoritative?: boolean } = {}): Promise<boolean> {
  const accepted = acceptSnapshot(previous, incoming, options);
  if (accepted === previous) return false;
  // Keep the previous actor until reconciliation, so changing an email also cleans up its old actor.
  const values = { ...accepted, communityId, actorId: previous?.actorId ?? null };
  await tx.insert(paywallStripeSubscriptions).values(values).onConflictDoUpdate({
    target: [paywallStripeSubscriptions.communityId, paywallStripeSubscriptions.subscriptionId],
    set: values,
  });
  return true;
}

function issueKey(issue: Issue): string {
  return JSON.stringify([issue.subscriptionId, issue.kind, issue.email ?? null, issue.priceId ?? null]);
}

/** Re-match all snapshots, reconcile issues, then compute each actor's union before changing any grants. */
async function reconcileCommunity(tx: Conn, communityId: string, mappings?: Mapping[]) {
  const prices = mappings ?? await getMappings(tx, communityId);
  const mappedPrices = new Set(prices.map((row) => row.priceId));
  const subscriptions = await tx.select().from(paywallStripeSubscriptions)
    .where(eq(paywallStripeSubscriptions.communityId, communityId));
  const actors = await tx.select({ id: core.actors.id, email: core.actors.email }).from(core.actors)
    .where(and(eq(core.actors.communityId, communityId), eq(core.actors.kind, "human")))
    .orderBy(asc(core.actors.id)).for("share");
  const actorsByEmail = new Map<string, string[]>();
  const actorIds = new Set(actors.map((actor) => actor.id));
  for (const actor of actors) {
    const email = normalizeEmail(actor.email);
    if (email) actorsByEmail.set(email, [...(actorsByEmail.get(email) ?? []), actor.id]);
  }
  const affected = new Set<string>();
  const byActor = new Map<string, SubscriptionSnapshot[]>();
  const issues = new Map<string, Issue>();
  for (const subscription of subscriptions) {
    if (subscription.actorId && actorIds.has(subscription.actorId)) affected.add(subscription.actorId);
    const email = normalizeEmail(subscription.email);
    const matches = email ? actorsByEmail.get(email) ?? [] : [];
    const actorId = matches.length === 1 ? matches[0]! : null;
    if (actorId) {
      affected.add(actorId);
      byActor.set(actorId, [...(byActor.get(actorId) ?? []), subscription]);
    } else {
      const issue: Issue = { subscriptionId: subscription.subscriptionId, kind: matches.length > 1 ? "ambiguous_email" : "unmatched_email", email, priceId: null };
      issues.set(issueKey(issue), issue);
    }
    for (const priceId of new Set(subscription.priceIds)) {
      if (mappedPrices.has(priceId)) continue;
      const issue: Issue = { subscriptionId: subscription.subscriptionId, kind: "unknown_price", email, priceId };
      issues.set(issueKey(issue), issue);
    }
    if (subscription.actorId !== actorId) {
      await tx.update(paywallStripeSubscriptions).set({ actorId })
        .where(and(eq(paywallStripeSubscriptions.communityId, communityId), eq(paywallStripeSubscriptions.subscriptionId, subscription.subscriptionId)));
    }
  }
  await reconcileIssues(tx, communityId, issues);
  // Lock existing core grants before deciding which paywall-owned rows can be removed.
  const memberships = await tx.select({ actorId: core.accessGroupMembers.actorId, accessGroupId: core.accessGroupMembers.accessGroupId, source: core.accessGroupMembers.source })
    .from(core.accessGroupMembers)
    .innerJoin(core.accessGroups, eq(core.accessGroups.id, core.accessGroupMembers.accessGroupId))
    .innerJoin(core.actors, eq(core.actors.id, core.accessGroupMembers.actorId))
    .where(and(eq(core.accessGroups.communityId, communityId), eq(core.actors.communityId, communityId), eq(core.actors.kind, "human")))
    .orderBy(asc(core.accessGroupMembers.actorId), asc(core.accessGroupMembers.accessGroupId))
    .for("update", { of: core.accessGroupMembers });
  const byMember = new Map<string, typeof memberships>();
  for (const membership of memberships) {
    byMember.set(membership.actorId, [...(byMember.get(membership.actorId) ?? []), membership]);
    if (membership.source === "paywall") affected.add(membership.actorId);
  }
  for (const actorId of [...affected].sort()) {
    const changes = computeEntitlements(byActor.get(actorId) ?? [], prices, byMember.get(actorId) ?? []);
    // Add before removing so overlapping space grants survive a mapping cutover.
    for (const accessGroupId of changes.add) await addToAccessGroup(tx, { actorId, accessGroupId, source: "paywall" });
    for (const accessGroupId of changes.remove) await removeFromAccessGroup(tx, { actorId, accessGroupId, source: "paywall" });
  }
}

async function reconcileIssues(tx: Conn, communityId: string, desired: Map<string, Issue>) {
  const open = await tx.select().from(paywallStripeIssues)
    .where(and(eq(paywallStripeIssues.communityId, communityId), isNull(paywallStripeIssues.resolvedAt)));
  const resolved: string[] = [];
  for (const issue of open) {
    const key = issueKey(issue);
    if (desired.has(key)) desired.delete(key);
    else resolved.push(issue.id);
  }
  for (let offset = 0; offset < resolved.length; offset += 500) {
    await tx.update(paywallStripeIssues).set({ resolvedAt: new Date() })
      .where(and(eq(paywallStripeIssues.communityId, communityId), inArray(paywallStripeIssues.id, resolved.slice(offset, offset + 500))));
  }
  const incoming = [...desired.values()].map((issue) => ({ ...issue, communityId }));
  for (let offset = 0; offset < incoming.length; offset += 500) {
    await tx.insert(paywallStripeIssues).values(incoming.slice(offset, offset + 500)).onConflictDoNothing();
  }
}
