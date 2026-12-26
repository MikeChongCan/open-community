import { and, count, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import type Stripe from "stripe";
import {
  defaultCommunity,
  DomainError,
  ensurePurchaser,
  formatPrice,
  getSetting,
  grantCoursePurchase,
  normalizePurchaseEmail,
  purchasableCourse,
  recordCoursePurchased,
  recordCourseRefunded,
  recordOrderNeedsReview,
  recordPurchaseCompleted,
  recordPurchaseRefunded,
  revokeCoursePurchase,
  type CoursePurchaseOffer,
  type CoursePurchaseOption,
} from "@terminus/core";
import { readSecret, schema as core, type Conn, type Db } from "@terminus/db";
import { matchLocale } from "@terminus/i18n";
import { EnvName } from "./contract";
import { createStripeClient, normalizeCheckoutSession, type CheckoutSessionSnapshot, type CommerceStripeClient } from "./stripe";
import { commerceStripeCheckoutAttempts, commerceStripeConfig, commerceStripeCustomers, commerceStripeEvents, commerceStripeGroups, commerceStripeOrders, commerceStripePlans, commerceStripeProducts, commerceStripeSubscriptions, type OrderStatus } from "./schema";
import { graceDaysOf, subscriptionEntitled, syncActorAccess } from "./access";
import { invoiceSubscriptionId, isDeletedMember, linkCustomer, syncSubscription } from "./groups";

export type Config = typeof commerceStripeConfig.$inferSelect;
export type Product = typeof commerceStripeProducts.$inferSelect;
export type OrderRow = typeof commerceStripeOrders.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export const PROVIDER = "stripe";

/** Every order change for a community runs under this lock: webhooks, reconcile and retries never interleave. */
export async function withCommunityLock<T>(db: Db, communityId: string, run: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('terminus.commerce-stripe'), hashtext(${communityId}))`);
    return run(tx);
  });
}

// --- Configuration and client ------------------------------------------------------------------------

export async function getConfig(db: Conn, communityId: string) {
  const [config] = await db.select().from(commerceStripeConfig).where(eq(commerceStripeConfig.communityId, communityId));
  return config ?? null;
}

/**
 * Whose Stripe credentials a community may use. The deployment's main community (COMMUNITY_SLUG, else the oldest, as
 * everywhere else) owns the instance's Stripe account: the settings center's `payments.*` (and the STRIPE_SECRET_KEY /
 * STRIPE_WEBHOOK_SECRET defaults behind them) and any `STRIPE_*` variable. Every other community only reads variables
 * under its own prefix, `STRIPE_<SLUG>_…` (slug uppercased, other characters as `_`), never the settings center.
 */
export type Tenant = { communityId: string; main: boolean; envPrefix: string };

export const envPrefixFor = (slug: string) => `STRIPE_${slug.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "")}_`;

/** Names `setConfig` accepts. */
export const STRIPE_ENV_NAME = /^STRIPE_[A-Z0-9_]+$/;

export async function tenantOf(db: Conn, communityId: string, mainSlug: string | undefined = process.env.COMMUNITY_SLUG): Promise<Tenant> {
  const [community] = await db.select({ slug: core.communities.slug }).from(core.communities).where(eq(core.communities.id, communityId));
  let main = false;
  try {
    main = !!community && (await defaultCommunity(db, mainSlug)).id === communityId;
  } catch {
    main = false;
  }
  return { communityId, main, envPrefix: envPrefixFor(community?.slug ?? communityId) };
}

/** Whether the community may read this variable: the main community any configured name, others only their own prefix. */
export const envAllowed = (tenant: Tenant, name: string | undefined) => !!name && (tenant.main || (STRIPE_ENV_NAME.test(name) && name.startsWith(tenant.envPrefix)));

export async function setConfig(
  db: Db,
  communityId: string,
  input: { stripeKeyEnv: string; webhookSecretEnv: string; automaticTax?: boolean; collectBillingAddress?: boolean; currency?: string; pastDueGraceDays?: number },
  mainSlug?: string,
) {
  const names = [input.stripeKeyEnv, input.webhookSecretEnv];
  if (!names.every((n) => EnvName.safeParse(n).success)) throw new DomainError("BAD_REQUEST", "Configure environment variable names, not credentials");
  if (!names.every((n) => STRIPE_ENV_NAME.test(n))) throw new DomainError("BAD_REQUEST", "Use environment variable names that start with STRIPE_ (uppercase letters, digits and _)");
  const tenant = await tenantOf(db, communityId, mainSlug);
  if (!tenant.main) {
    const wrongPrefix = new DomainError("BAD_REQUEST", `This community's variables must start with ${tenant.envPrefix}`);
    if (!names.every((n) => n.startsWith(tenant.envPrefix) && n.length > tenant.envPrefix.length)) throw wrongPrefix;
    // Names another community configured, or under another community's longer prefix (slug "a" vs "a-b"), stay theirs.
    const others = await db
      .select({ stripeKeyEnv: commerceStripeConfig.stripeKeyEnv, webhookSecretEnv: commerceStripeConfig.webhookSecretEnv })
      .from(commerceStripeConfig)
      .where(sql`${commerceStripeConfig.communityId} <> ${communityId}`);
    const taken = new Set(others.flatMap((o) => [o.stripeKeyEnv, o.webhookSecretEnv]));
    const prefixes = (await db.select({ slug: core.communities.slug }).from(core.communities).where(sql`${core.communities.id} <> ${communityId}`))
      .map((c) => envPrefixFor(c.slug))
      .filter((p) => p.length > tenant.envPrefix.length && p.startsWith(tenant.envPrefix));
    if (names.some((n) => taken.has(n) || prefixes.some((p) => n.startsWith(p)))) throw wrongPrefix;
  }
  const values = {
    stripeKeyEnv: input.stripeKeyEnv,
    webhookSecretEnv: input.webhookSecretEnv,
    automaticTax: input.automaticTax ?? false,
    collectBillingAddress: input.collectBillingAddress ?? false,
    // Left out: unchanged (the column defaults apply to a new config).
    ...(input.currency ? { currency: input.currency.toLowerCase() } : {}),
    ...(input.pastDueGraceDays !== undefined ? { pastDueGraceDays: input.pastDueGraceDays } : {}),
    updatedAt: new Date(),
  };
  const [config] = await db
    .insert(commerceStripeConfig)
    .values({ communityId, ...values })
    .onConflictDoUpdate({ target: commerceStripeConfig.communityId, set: values })
    .returning();
  return config!;
}

/** The secret named by an environment reference: `NAME`, else the file named by `NAME_FILE` (Docker/Yoho secrets). */
export function envValue(name: string | undefined) {
  if (!name || !EnvName.safeParse(name).success) return undefined;
  if (!Object.hasOwn(process.env, name) && !Object.hasOwn(process.env, `${name}_FILE`)) return undefined;
  try {
    return readSecret(name) || undefined;
  } catch {
    return undefined;
  }
}

type Secret = { value: string; source: "env" | "settings" } | undefined;

async function secretFor(db: Conn, config: Pick<Config, "communityId"> | null, name: string | undefined, setting: "payments.stripeSecretKey" | "payments.stripeWebhookSecret", mainSlug?: string): Promise<Secret> {
  if (!config) return undefined;
  const tenant = await tenantOf(db, config.communityId, mainSlug);
  const fromEnv = envAllowed(tenant, name) ? envValue(name) : undefined;
  if (fromEnv) return { value: fromEnv, source: "env" };
  if (!tenant.main) return undefined;
  const saved = (await getSetting(db as Db, setting)) || undefined;
  return saved ? { value: saved, source: "settings" } : undefined;
}

/**
 * The Stripe secret key and where it came from: the environment variable the community's config names (it wins; for
 * communities other than the main one, only under their own prefix), else, for the main community only, the settings
 * center's `payments.stripeSecretKey` (STRIPE_SECRET_KEY > saved setting). Undefined without a config row or a key.
 */
export const stripeSecretKeySource = (db: Conn, config: Pick<Config, "communityId" | "stripeKeyEnv"> | null, mainSlug?: string) =>
  secretFor(db, config, config?.stripeKeyEnv, "payments.stripeSecretKey", mainSlug);

export async function stripeSecretKey(db: Conn, config: Pick<Config, "communityId" | "stripeKeyEnv"> | null, mainSlug?: string) {
  return (await stripeSecretKeySource(db, config, mainSlug))?.value;
}

/** The webhook signing secret: the config's environment variable, else (main community only) `payments.stripeWebhookSecret`. */
export async function stripeWebhookSecret(db: Conn, config: Pick<Config, "communityId" | "webhookSecretEnv"> | null, mainSlug?: string) {
  return (await secretFor(db, config, config?.webhookSecretEnv, "payments.stripeWebhookSecret", mainSlug))?.value;
}

/**
 * The mode of the configured key: live (true), test (false), or unknown without a key (null). Only orders and
 * subscriptions made in the key's mode grant access, so test purchases made before switching to the live key stop
 * counting.
 */
export async function keyLivemode(db: Conn, communityId: string, mainSlug?: string) {
  const key = await stripeSecretKey(db, await getConfig(db, communityId), mainSlug);
  return key ? /^[rs]k_live_/.test(key) : null;
}

/** Restricted keys (rk_test_/rk_live_) are expected; a full secret key is accepted in test mode only (stripe-mock, local trials). */
export const ACCEPTED_KEY = /^(?:rk_(?:live|test)_|sk_test_)[A-Za-z0-9_]+$/;

/** The configured client, or the injected one (tests). Provider errors never cross the boundary with their details. */
export async function resolveClient(db: Conn, communityId: string, injected?: CommerceStripeClient, mainSlug?: string): Promise<CommerceStripeClient> {
  if (injected) return injected;
  const config = await getConfig(db, communityId);
  if (!config) throw new DomainError("BAD_REQUEST", "Stripe is not configured", "PAYMENTS_NOT_CONFIGURED");
  const key = await stripeSecretKey(db, config, mainSlug);
  if (!key || !ACCEPTED_KEY.test(key)) throw new DomainError("BAD_REQUEST", "A Stripe restricted key (or a test-mode secret key) is required", "PAYMENTS_NOT_CONFIGURED");
  return createStripeClient(key, process.env.STRIPE_API_BASE || undefined);
}

/** Runs a Stripe call; SDK errors (which can carry request details) become a generic error. */
export async function stripeCall<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError("BAD_REQUEST", "Stripe could not complete the request", "PAYMENT_PROVIDER_ERROR");
  }
}

// --- Prices ----------------------------------------------------------------------------------------

export async function listPrices(db: Conn, communityId: string) {
  const rows = await db
    .select({ product: commerceStripeProducts, name: core.spaces.name, slug: core.courses.slug, access: core.courses.access })
    .from(commerceStripeProducts)
    .innerJoin(core.courses, eq(core.courses.spaceId, commerceStripeProducts.courseId))
    .innerJoin(core.spaces, eq(core.spaces.id, commerceStripeProducts.courseId))
    .where(eq(commerceStripeProducts.communityId, communityId))
    .orderBy(core.spaces.position, core.spaces.createdAt);
  return rows.map(presentPrice);
}

function presentPrice(r: { product: Product; name: string; slug: string | null; access: string }) {
  return {
    courseId: r.product.courseId,
    courseName: r.name,
    courseSlug: r.slug,
    courseAccess: r.access,
    amount: r.product.amount,
    currency: r.product.currency,
    priceDisplay: formatPrice(r.product.amount, r.product.currency),
    allowPromotionCodes: r.product.allowPromotionCodes,
    active: r.product.active,
    stripeProductId: r.product.stripeProductId,
    stripePriceId: r.product.stripePriceId,
    updatedAt: r.product.updatedAt,
  };
}

async function priceRow(db: Conn, communityId: string, courseId: string) {
  const [row] = (await listPrices(db, communityId)).filter((p) => p.courseId === courseId);
  return row!;
}

/**
 * Prices a course. Stripe Prices are immutable: a new amount or currency creates a new Price on the course's Product
 * (created on first use) and archives the previous one. Or an existing one-time Price is adopted as is.
 */
export async function setPrice(
  db: Db,
  communityId: string,
  input: { courseId: string; amount?: number; currency: string; priceId?: string; allowPromotionCodes: boolean; active: boolean },
  injected?: CommerceStripeClient,
  mainSlug?: string,
) {
  const found = await purchasableCourse(db, communityId, input.courseId);
  if (!found) throw new DomainError("NOT_FOUND", "Course not found", "COURSE_NOT_FOUND");
  const client = await resolveClient(db, communityId, injected, mainSlug);
  const [existing] = await db.select().from(commerceStripeProducts).where(eq(commerceStripeProducts.courseId, input.courseId));
  const metadata = { community_id: communityId, course_id: input.courseId };
  let stripeProductId = existing?.stripeProductId ?? null;
  let stripePriceId: string;
  let amount: number;
  let currency: string;
  if (input.priceId) {
    const price = await stripeCall(() => client.retrievePrice(input.priceId!));
    if (price.type !== "one_time" || !price.active || price.unitAmount === null) throw new DomainError("BAD_REQUEST", "Use an active one-time Stripe Price with a fixed amount");
    stripePriceId = price.id;
    stripeProductId = price.productId;
    amount = price.unitAmount;
    currency = price.currency;
  } else {
    amount = input.amount!;
    currency = input.currency;
    if (!stripeProductId) {
      stripeProductId = (await stripeCall(() => client.createProduct({ name: found.space.name, description: found.course.subtitle ?? found.space.description, metadata }))).id;
    } else {
      await stripeCall(() => client.updateProduct(stripeProductId!, { name: found.space.name, active: true }));
    }
    if (existing && existing.amount === amount && existing.currency === currency && existing.stripeProductId === stripeProductId) {
      stripePriceId = existing.stripePriceId;
    } else {
      stripePriceId = (await stripeCall(() => client.createPrice({ productId: stripeProductId!, unitAmount: amount, currency, metadata }))).id;
    }
  }
  if (existing && existing.stripePriceId !== stripePriceId && existing.stripeProductId && !input.priceId) {
    // Archive the replaced price (adopted Dashboard prices are left alone).
    await stripeCall(() => client.archivePrice(existing.stripePriceId)).catch(() => undefined);
  }
  const values = { communityId, stripeProductId, stripePriceId, amount, currency, allowPromotionCodes: input.allowPromotionCodes, active: input.active, updatedAt: new Date() };
  await db.insert(commerceStripeProducts).values({ courseId: input.courseId, ...values }).onConflictDoUpdate({ target: commerceStripeProducts.courseId, set: values });
  return priceRow(db, communityId, input.courseId);
}

export async function removePrice(db: Db, communityId: string, courseId: string) {
  await db
    .update(commerceStripeProducts)
    .set({ active: false, updatedAt: new Date() })
    .where(and(eq(commerceStripeProducts.communityId, communityId), eq(commerceStripeProducts.courseId, courseId)));
}

/** The core's view of prices (course API and sales pages): listed, priced courses of a configured community. */
export async function offers(db: Db, input: { communityId: string; courseIds: string[]; communitySlug?: string }, injected?: CommerceStripeClient) {
  const out = new Map<string, CoursePurchaseOffer>();
  if (!input.courseIds.length) return out;
  const config = await getConfig(db, input.communityId);
  const sellable = !!injected || ACCEPTED_KEY.test((await stripeSecretKey(db, config, input.communitySlug)) ?? "");
  const [rows, plans] = await Promise.all([
    db
      .select()
      .from(commerceStripeProducts)
      .where(and(eq(commerceStripeProducts.communityId, input.communityId), inArray(commerceStripeProducts.courseId, input.courseIds), eq(commerceStripeProducts.active, true))),
    db
      .select()
      .from(commerceStripePlans)
      .where(and(eq(commerceStripePlans.communityId, input.communityId), inArray(commerceStripePlans.courseId, input.courseIds), eq(commerceStripePlans.active, true))),
  ]);
  for (const courseId of input.courseIds) {
    const once = rows.find((p) => p.courseId === courseId);
    const recurring = plans.filter((p) => p.courseId === courseId && p.interval !== "one_time").sort((a, b) => (a.interval === b.interval ? 0 : a.interval === "month" ? -1 : 1));
    const options: CoursePurchaseOption[] = [
      ...(once ? [{ planId: null, interval: "one_time" as const, amount: once.amount, currency: once.currency, priceDisplay: formatPrice(once.amount, once.currency) }] : []),
      ...recurring.map((p) => ({ planId: p.id, interval: p.interval, amount: p.amount, currency: p.currency, priceDisplay: formatPrice(p.amount, p.currency) })),
    ];
    const head = options[0];
    if (head) out.set(courseId, { amount: head.amount, currency: head.currency, priceDisplay: head.priceDisplay, purchasable: sellable, options });
  }
  return out;
}

// --- Checkout --------------------------------------------------------------------------------------

export const sha256 = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");

const courseLanding = (webUrl: string, course: { spaceId: string; slug: string | null }) => (course.slug ? `${webUrl}/learn/${course.slug}` : `${webUrl}/courses/${course.spaceId}`);
export const courseUrl = (webUrl: string | undefined, courseId: string) => `${(webUrl ?? "").replace(/\/$/, "")}/courses/${courseId}`;
/** A group's page in the web app (its sales page for visitors, its access for members). */
export const groupUrl = (webUrl: string | undefined, slug: string) => `${(webUrl ?? "").replace(/\/$/, "")}/groups/${slug}`;

type Plan = typeof commerceStripePlans.$inferSelect;

async function activePlan(db: Conn, communityId: string, planId: string) {
  const [plan] = await db.select().from(commerceStripePlans).where(and(eq(commerceStripePlans.id, planId), eq(commerceStripePlans.communityId, communityId), eq(commerceStripePlans.active, true)));
  return plan ?? null;
}

/** What a checkout sells: the Price, the order's target and name, and where Stripe sends the buyer back. */
type Sale = {
  targetType: "course" | "group";
  courseId: string | null;
  accessGroupId: string | null;
  name: string;
  plan: Plan | null;
  priceId: string;
  amount: number;
  currency: string;
  allowPromotionCodes: boolean;
  landing: string;
  successBase: string;
};

/**
 * Resolves what is being bought and checks it is for sale: a course's one-time price (no plan) or one of its
 * subscription plans; a listed group's plan matching its mode (month/year for subscription, one_time for one-time).
 * Guests buy only what has a public sales page (never a secret course).
 */
async function saleFor(db: Conn, input: { communityId: string; courseId?: string; accessGroupId?: string; planId?: string; webUrl: string; guest: boolean }): Promise<Sale> {
  const webUrl = input.webUrl.replace(/\/$/, "");
  if (input.courseId) {
    const found = await purchasableCourse(db, input.communityId, input.courseId);
    if (!found || found.course.access !== "paid") throw new DomainError("BAD_REQUEST", "This course is not for sale", "COURSE_NOT_FOR_SALE");
    if (input.guest && (found.space.visibility === "secret" || !found.course.publicSalesPage)) throw new DomainError("NOT_FOUND", "Course not found", "COURSE_NOT_FOUND");
    const landing = courseLanding(webUrl, found.course);
    const successBase = `${landing}${found.course.slug ? "/success" : ""}`;
    if (input.planId) {
      const plan = await activePlan(db, input.communityId, input.planId);
      if (!plan || plan.courseId !== input.courseId || plan.interval === "one_time") throw new DomainError("BAD_REQUEST", "Choose a price to continue", "PLAN_NOT_FOUND");
      return { targetType: "course", courseId: found.space.id, accessGroupId: null, name: found.space.name, plan, priceId: plan.stripePriceId, amount: plan.amount, currency: plan.currency, allowPromotionCodes: false, landing, successBase };
    }
    const [product] = await db.select().from(commerceStripeProducts).where(and(eq(commerceStripeProducts.courseId, input.courseId), eq(commerceStripeProducts.communityId, input.communityId)));
    if (!product?.active) throw new DomainError("BAD_REQUEST", "This course is not for sale", "COURSE_NOT_FOR_SALE");
    return { targetType: "course", courseId: found.space.id, accessGroupId: null, name: found.space.name, plan: null, priceId: product.stripePriceId, amount: product.amount, currency: product.currency, allowPromotionCodes: product.allowPromotionCodes, landing, successBase };
  }
  const [row] = await db
    .select({ listing: commerceStripeGroups, name: core.accessGroups.name })
    .from(commerceStripeGroups)
    .innerJoin(core.accessGroups, eq(core.accessGroups.id, commerceStripeGroups.accessGroupId))
    .where(and(eq(commerceStripeGroups.accessGroupId, input.accessGroupId!), eq(commerceStripeGroups.communityId, input.communityId)));
  if (!row || !row.listing.active || (input.guest && !row.listing.publicSalesPage)) throw new DomainError("NOT_FOUND", "Group not found", "GROUP_NOT_FOUND");
  if (row.listing.mode === "free") throw new DomainError("BAD_REQUEST", "This group is free to join", "GROUP_NOT_FOR_SALE");
  const plan = input.planId ? await activePlan(db, input.communityId, input.planId) : null;
  const fits = plan && plan.accessGroupId === input.accessGroupId && (row.listing.mode === "one_time" ? plan.interval === "one_time" : plan.interval !== "one_time");
  if (!fits) throw new DomainError("BAD_REQUEST", "Choose a price to continue", "PLAN_NOT_FOUND");
  const landing = groupUrl(webUrl, row.listing.slug);
  return {
    targetType: "group",
    courseId: null,
    accessGroupId: row.listing.accessGroupId,
    name: row.name,
    plan,
    priceId: plan.stripePriceId,
    amount: plan.amount,
    currency: plan.currency,
    allowPromotionCodes: row.listing.allowPromotionCodes,
    landing,
    successBase: `${landing}/success`,
  };
}

/** A pending checkout older than this is not reused: the session has very likely expired. */
export const PENDING_CHECKOUT_WINDOW_MS = 24 * 60 * 60_000;

export type AlreadyOwnedCheck = { kind: "subscription" | "pending"; orderId: string | null; url: string | null };

/**
 * Whether this member already bought or is mid-buying the same thing, so a new Stripe session must not be made (two
 * open tabs, paying and coming back, an already-subscribed member checking out again): a granting subscription on one
 * of the target's plans, or a recent `pending` order for the same plan and mode (whose still-open session URL is
 * returned when Stripe has one). A different plan (yearly after monthly) is a different purchase: it gets a new session.
 */
async function alreadyCheckingOut(
  db: Conn,
  communityId: string,
  actorId: string,
  target: { courseId?: string; accessGroupId?: string; priceId: string; planId: string | null; mode: "payment" | "subscription" },
  client: CommerceStripeClient,
): Promise<AlreadyOwnedCheck | null> {
  const targetWhere = target.accessGroupId ? eq(commerceStripeOrders.accessGroupId, target.accessGroupId) : eq(commerceStripeOrders.courseId, target.courseId!);
  const sameSale = and(
    targetWhere,
    eq(commerceStripeOrders.mode, target.mode),
    eq(commerceStripeOrders.stripePriceId, target.priceId),
    target.planId ? eq(commerceStripeOrders.planId, target.planId) : isNull(commerceStripeOrders.planId),
  );
  const [pending] = await db
    .select({ id: commerceStripeOrders.id, sessionId: commerceStripeOrders.checkoutSessionId, mode: commerceStripeOrders.mode })
    .from(commerceStripeOrders)
    .where(and(eq(commerceStripeOrders.communityId, communityId), eq(commerceStripeOrders.actorId, actorId), sameSale, eq(commerceStripeOrders.status, "pending"), gte(commerceStripeOrders.createdAt, new Date(Date.now() - PENDING_CHECKOUT_WINDOW_MS))))
    .orderBy(desc(commerceStripeOrders.createdAt))
    .limit(1);
  if (pending) {
    // The URL is not stored: read the session back and reuse it only while Stripe still has it open. A pending order
    // whose session is gone (expired, paid and lost) does not block a fresh checkout.
    const session = await stripeCall(() => client.retrieveCheckoutSession(pending.sessionId)).catch(() => null);
    if (session?.status === "open" && session.url) return { kind: "pending", orderId: pending.id, url: session.url };
    return null;
  }
  // A granting subscription to this target's plan (the same statuses `syncActorAccess` grants on).
  const [plan] = await db
    .select({ id: commerceStripePlans.id })
    .from(commerceStripePlans)
    .where(and(eq(commerceStripePlans.communityId, communityId), eq(commerceStripePlans.stripePriceId, target.priceId)))
    .limit(1);
  if (!plan) return null;
  const grace = await graceDaysOf(db, communityId);
  const livemode = await keyLivemode(db, communityId);
  const subs = await db
    .select({ status: commerceStripeSubscriptions.status, pastDueSince: commerceStripeSubscriptions.pastDueSince, priceIds: commerceStripeSubscriptions.priceIds })
    .from(commerceStripeSubscriptions)
    .where(and(eq(commerceStripeSubscriptions.communityId, communityId), eq(commerceStripeSubscriptions.actorId, actorId), livemode === null ? undefined : eq(commerceStripeSubscriptions.livemode, livemode)));
  return subs.some((s) => s.priceIds.includes(target.priceId) && subscriptionEntitled(s, grace)) ? { kind: "subscription", orderId: null, url: null } : null;
}

/** Apple's "Hide My Email" relay addresses: omit from Stripe prefill so the member enters a deliverable receipt address. */
export function isAppleRelayEmail(email: string | null | undefined): boolean {
  return typeof email === "string" && email.trim().toLowerCase().endsWith("@privaterelay.appleid.com");
}

/**
 * Starts a Stripe Checkout: a `pending` order and its session, `mode=payment` for one-time prices and
 * `mode=subscription` for monthly/yearly plans. Members pass `actorId` (and their email; a member with a Stripe
 * Customer of ours reuses it, so all their subscriptions share one Customer Portal; one without gets a Customer made
 * now and linked, so later subscriptions land on the same one); guests pass neither and get a one-time `claim` secret
 * in their success URL.
 */
export async function startCheckout(
  db: Db,
  input: {
    communityId: string;
    courseId?: string;
    accessGroupId?: string;
    planId?: string;
    webUrl: string;
    actorId?: string;
    email?: string | null;
    guest: boolean;
    clientHash?: string;
    /** The sales page's language (guests): kept on the order and in Stripe's metadata for the buyer's emails. */
    locale?: string | null;
  },
  injected?: CommerceStripeClient,
  mainSlug?: string,
) {
  const sale = await saleFor(db, input);
  const config = await getConfig(db, input.communityId);
  const client = await resolveClient(db, input.communityId, injected, mainSlug);
  const target = { courseId: sale.courseId ?? undefined, accessGroupId: sale.accessGroupId ?? undefined };
  const mode = sale.plan && sale.plan.interval !== "one_time" ? "subscription" : "payment";
  if (input.actorId) {
    const owned = await alreadyCheckingOut(db, input.communityId, input.actorId, { ...target, priceId: sale.priceId, planId: sale.plan?.id ?? null, mode }, client);
    if (owned) return { url: owned.url, orderId: owned.orderId ?? null, claim: null, alreadyOwned: owned.kind === "subscription" };
  }
  // Counted before any Stripe call, so a burst of requests cannot all pass the check while their sessions are made.
  if (input.guest) await reserveCheckout(db, `${input.communityId}:guest:${input.clientHash ?? "unknown"}`, GUEST_CHECKOUT_LIMIT);
  else if (input.actorId) await reserveCheckout(db, `${input.communityId}:member:${input.actorId}`, MEMBER_CHECKOUT_LIMIT);
  const locale = matchLocale(input.locale);
  const orderId = Bun.randomUUIDv7();
  const claim = input.guest ? Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url") : null;
  const success = `${sale.successBase}?session_id={CHECKOUT_SESSION_ID}${claim ? `&claim=${claim}` : ""}`;
  const metadata: Record<string, string> = {
    community_id: input.communityId,
    ...(sale.courseId ? { course_id: sale.courseId } : { group_id: sale.accessGroupId! }),
    ...(sale.plan ? { plan_id: sale.plan.id } : {}),
    order_id: orderId,
    guest: input.guest ? "1" : "0",
    ...(locale ? { locale } : {}),
  };
  const livemode = await keyLivemode(db, input.communityId, mainSlug);
  let [customer] = input.actorId
    ? await db
        .select({ id: commerceStripeCustomers.customerId })
        .from(commerceStripeCustomers)
        .where(and(eq(commerceStripeCustomers.communityId, input.communityId), eq(commerceStripeCustomers.actorId, input.actorId), livemode === null ? undefined : eq(commerceStripeCustomers.livemode, livemode)))
    : [];
  const normalizedEmail = normalizePurchaseEmail(input.email);
  const stripeEmail = isAppleRelayEmail(normalizedEmail) ? null : normalizedEmail;
  // A subscription needs a Customer so every subscription of this member shares one portal: make and link one when
  // there is none (a one-time payment does not: no portal is involved).
  if (!customer && input.actorId && mode === "subscription") {
    const [actor] = await db.select({ name: core.actors.displayName }).from(core.actors).where(eq(core.actors.id, input.actorId));
    const made = await stripeCall(() =>
      // The email is part of the key when present: Stripe refuses a reused key with different parameters for 24 hours,
      // so a corrected address (or a link that failed after the create) would otherwise be stuck on the old Customer.
      // For an Apple private relay address (or missing email), omit email so Stripe collects one on Checkout.
      client.createCustomer({
        ...(stripeEmail ? { email: stripeEmail } : {}),
        name: actor?.name ?? null,
        metadata: { community_id: input.communityId, actor_id: input.actorId! },
        idempotencyKey: stripeEmail ? `terminus-customer-${input.actorId}-${stripeEmail}` : `terminus-customer-${input.actorId}`,
      }),
    );
    await linkCustomer(db, input.communityId, input.actorId, made.id, livemode ?? false);
    customer = { id: made.id };
  }
  const session = await stripeCall(() =>
    client.createCheckoutSession({
      mode,
      priceId: sale.priceId,
      successUrl: success,
      cancelUrl: sale.landing,
      clientReferenceId: input.actorId,
      customerId: customer?.id,
      customerEmail: stripeEmail ?? undefined,
      allowPromotionCodes: sale.allowPromotionCodes,
      automaticTax: config?.automaticTax ?? false,
      collectBillingAddress: config?.collectBillingAddress ?? false,
      metadata,
      locale,
      idempotencyKey: `terminus-order-${orderId}`,
    }),
  );
  if (!session.url) throw new DomainError("BAD_REQUEST", "Stripe did not return a checkout page", "PAYMENT_PROVIDER_ERROR");
  await db.insert(commerceStripeOrders).values({
    id: orderId,
    communityId: input.communityId,
    targetType: sale.targetType,
    courseId: sale.courseId,
    accessGroupId: sale.accessGroupId,
    planId: sale.plan?.id ?? null,
    mode,
    courseName: sale.name,
    actorId: input.actorId ?? null,
    email: normalizePurchaseEmail(input.email),
    stripeAccountId: config?.stripeAccountId ?? null,
    checkoutSessionId: session.id,
    stripePriceId: sale.priceId,
    amount: sale.amount,
    currency: sale.currency,
    guest: input.guest,
    claimHash: claim ? sha256(claim) : null,
    clientHash: input.clientHash ?? null,
    locale,
  });
  return { url: session.url, orderId, claim, alreadyOwned: false };
}

/** Guest checkouts per address in the window before a new one is refused. */
export const GUEST_CHECKOUT_LIMIT = { max: 5, windowMs: 10 * 60_000 };
/** A signed-in member's checkouts: lenient (reused open sessions do not count), only a stop for scripted abuse. */
export const MEMBER_CHECKOUT_LIMIT = { max: 20, windowMs: 10 * 60_000 };

/**
 * Takes one checkout slot for `key`, or refuses when the window is full. The count and the insert run under a lock on
 * the key, so concurrent requests are counted one after another; the Stripe call happens after the slot is taken.
 */
export async function reserveCheckout(db: Db, key: string, limit: { max: number; windowMs: number }) {
  const ok = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('terminus.commerce-stripe.checkout'), hashtext(${key}))`);
    const since = new Date(Date.now() - limit.windowMs);
    // Other addresses' expired slots are cleared by the worker's sweep (see `clearCheckoutAttempts`).
    await tx.delete(commerceStripeCheckoutAttempts).where(and(eq(commerceStripeCheckoutAttempts.key, key), lt(commerceStripeCheckoutAttempts.createdAt, since)));
    const [row] = await tx.select({ n: count() }).from(commerceStripeCheckoutAttempts).where(and(eq(commerceStripeCheckoutAttempts.key, key), gte(commerceStripeCheckoutAttempts.createdAt, since)));
    if ((row?.n ?? 0) >= limit.max) return false;
    await tx.insert(commerceStripeCheckoutAttempts).values({ key });
    return true;
  });
  if (!ok) throw new DomainError("TOO_MANY_REQUESTS", "Too many checkouts; try again in a few minutes", "CHECKOUT_RATE_LIMITED");
}

/** Checkout slots over an hour old (past every rate-limit window): the sweep deletes them, so addresses that never come back do not pile up. */
export async function clearCheckoutAttempts(db: Conn, now = new Date()) {
  await db.delete(commerceStripeCheckoutAttempts).where(lt(commerceStripeCheckoutAttempts.createdAt, new Date(now.getTime() - 60 * 60_000)));
}

// --- Webhook processing ----------------------------------------------------------------------------

export type EventResult = { duplicate?: boolean; ignored?: boolean; orderId?: string; status?: OrderStatus | string; subscriptionId?: string };

/** Statuses after which a completed payment never grants again. */
const CLOSED: OrderStatus[] = ["refunded", "disputed"];
const PAID: OrderStatus[] = ["paid", "partially_refunded"];

async function orderBySession(db: Conn, sessionId: string) {
  const [order] = await db.select().from(commerceStripeOrders).where(eq(commerceStripeOrders.checkoutSessionId, sessionId));
  return order ?? null;
}

async function orderByPaymentIntent(db: Conn, communityId: string, paymentIntentId: string) {
  const [order] = await db
    .select()
    .from(commerceStripeOrders)
    .where(and(eq(commerceStripeOrders.communityId, communityId), eq(commerceStripeOrders.paymentIntentId, paymentIntentId)));
  return order ?? null;
}

export async function eventSeen(db: Conn, communityId: string, eventId: string) {
  const [row] = await db.select({ id: commerceStripeEvents.eventId }).from(commerceStripeEvents).where(and(eq(commerceStripeEvents.communityId, communityId), eq(commerceStripeEvents.eventId, eventId)));
  return !!row;
}

/** Records the event as applied inside the transaction that applies it; false when it already was. */
export async function claimEvent(tx: Tx, communityId: string, event: Stripe.Event) {
  const [row] = await tx.insert(commerceStripeEvents).values({ communityId, eventId: event.id, type: event.type }).onConflictDoNothing().returning();
  return !!row;
}

/**
 * Forgets an event recorded as applied, so Stripe's retry of a delivery whose work failed after the commit is
 * processed again instead of being answered as a duplicate.
 */
export async function releaseEvent(db: Db, communityId: string, eventId: string) {
  await db.delete(commerceStripeEvents).where(and(eq(commerceStripeEvents.communityId, communityId), eq(commerceStripeEvents.eventId, eventId)));
}

const UUID = /^[0-9a-f-]{36}$/i;

/**
 * The order for a session: ours (made at checkout), or one recorded now from the session's metadata (a lost insert,
 * or a session made outside the app that names this community and a course or group). Other communities: null.
 */
async function ensureOrder(tx: Tx, communityId: string, session: CheckoutSessionSnapshot) {
  const existing = await orderBySession(tx, session.id);
  if (existing) return existing.communityId === communityId ? existing : null;
  const md = session.metadata;
  if (md.community_id !== communityId || (!md.course_id && !md.group_id)) return null;
  const courseId = md.course_id && UUID.test(md.course_id) ? md.course_id : null;
  const groupId = !courseId && md.group_id && UUID.test(md.group_id) ? md.group_id : null;
  const found = courseId ? await purchasableCourse(tx, communityId, courseId) : null;
  const [group] = groupId ? await tx.select({ id: core.accessGroups.id, name: core.accessGroups.name }).from(core.accessGroups).where(and(eq(core.accessGroups.id, groupId), eq(core.accessGroups.communityId, communityId))) : [];
  const [plan] = md.plan_id && UUID.test(md.plan_id) ? await tx.select().from(commerceStripePlans).where(and(eq(commerceStripePlans.id, md.plan_id), eq(commerceStripePlans.communityId, communityId))) : [];
  const [actor] = session.clientReferenceId && UUID.test(session.clientReferenceId)
    ? await tx.select({ id: core.actors.id }).from(core.actors).where(and(eq(core.actors.id, session.clientReferenceId), eq(core.actors.communityId, communityId)))
    : [];
  const [order] = await tx
    .insert(commerceStripeOrders)
    .values({
      communityId,
      targetType: groupId ? "group" : "course",
      courseId: found ? found.space.id : null,
      accessGroupId: group?.id ?? null,
      planId: plan?.id ?? null,
      mode: session.mode === "subscription" ? "subscription" : "payment",
      subscriptionId: session.subscriptionId ?? null,
      courseName: found?.space.name ?? group?.name ?? "",
      actorId: actor?.id ?? null,
      email: normalizePurchaseEmail(session.email),
      checkoutSessionId: session.id,
      paymentIntentId: session.paymentIntentId,
      amount: session.amountTotal ?? 0,
      currency: session.currency ?? "usd",
      guest: !actor,
      locale: matchLocale(md.locale),
      livemode: session.livemode,
    })
    .onConflictDoNothing()
    .returning();
  return order ?? (await orderBySession(tx, session.id));
}

type Buyer = { status: "ok"; actorId: string; newAccount: boolean } | { status: "banned"; actorId: string } | { status: "missing"; reason: string };

/** Who gets the purchase: the member who started checkout, else the account for the payment email (created if new). */
async function resolveBuyer(db: Db, communityId: string, order: OrderRow | null, session: CheckoutSessionSnapshot): Promise<Buyer> {
  if (order?.actorId) {
    const [actor] = await db.select({ id: core.actors.id, status: core.actors.status }).from(core.actors).where(eq(core.actors.id, order.actorId));
    if (actor?.status === "banned") return { status: "banned", actorId: actor.id };
    if (actor) return { status: "ok", actorId: actor.id, newAccount: false };
  }
  const email = normalizePurchaseEmail(session.email) ?? order?.email ?? null;
  if (!email) return { status: "missing", reason: "no_email" };
  const purchaser = await ensurePurchaser(db, { communityId, email, name: session.name, language: order?.locale ?? session.metadata.locale });
  if (purchaser.status === "banned") return { status: "banned", actorId: purchaser.actor.id };
  return { status: "ok", actorId: purchaser.actor.id, newAccount: purchaser.createdUser };
}

const eventStamp = (event?: { id: string; created: number }) => (event ? { lastEventId: event.id, lastEventCreated: event.created } : {});

type PriceTarget = { communityId: string; courseId: string | null | undefined; accessGroupId?: string | null; planId?: string | null };

/** The target of a session from its metadata, before an order exists. */
const targetOfSession = (communityId: string, session: CheckoutSessionSnapshot): PriceTarget => ({
  communityId,
  courseId: session.metadata.course_id && UUID.test(session.metadata.course_id) ? session.metadata.course_id : null,
  accessGroupId: session.metadata.group_id && UUID.test(session.metadata.group_id) ? session.metadata.group_id : null,
  planId: session.metadata.plan_id && UUID.test(session.metadata.plan_id) ? session.metadata.plan_id : null,
});

/**
 * An order recorded from a session's metadata (not made at checkout, so it has no price of ours) is trusted only when
 * the session paid our price: anyone holding the Stripe account can make a session with our metadata at any price.
 * - one-time (a course's price, or a one-time plan): same currency, and the total plus discounts at least our amount;
 * - subscription: the plan it names is ours and sells this target (the subscription itself only grants through its
 *   price ids, which must be one of our plans' Prices).
 * Returns our Price id on success.
 */
async function recoveredPriceCheck(db: Conn, order: PriceTarget, session: CheckoutSessionSnapshot): Promise<{ ok: true; priceId: string } | { ok: false }> {
  if (!order.courseId && !order.accessGroupId) return { ok: false };
  if (order.planId) {
    const [plan] = await db.select().from(commerceStripePlans).where(and(eq(commerceStripePlans.id, order.planId), eq(commerceStripePlans.communityId, order.communityId)));
    if (!plan || (order.accessGroupId ? plan.accessGroupId !== order.accessGroupId : plan.courseId !== order.courseId)) return { ok: false };
    if (session.mode === "subscription") return plan.interval === "one_time" ? { ok: false } : { ok: true, priceId: plan.stripePriceId };
    if (plan.interval !== "one_time" || session.amountTotal === null) return { ok: false };
    const priced = session.amountTotal + (session.amountDiscount ?? 0);
    if ((session.currency ?? "").toLowerCase() !== plan.currency.toLowerCase() || priced < plan.amount) return { ok: false };
    return { ok: true, priceId: plan.stripePriceId };
  }
  if (!order.courseId || session.mode === "subscription") return { ok: false };
  const [product] = await db.select().from(commerceStripeProducts).where(and(eq(commerceStripeProducts.courseId, order.courseId), eq(commerceStripeProducts.communityId, order.communityId)));
  if (!product || session.amountTotal === null) return { ok: false };
  const priced = session.amountTotal + (session.amountDiscount ?? 0);
  if ((session.currency ?? "").toLowerCase() !== product.currency.toLowerCase() || priced < product.amount) return { ok: false };
  return { ok: true, priceId: product.stripePriceId };
}

/** What an order bought, as the core's purchase events name it (null when the course or group is gone). */
async function purchaseSubject(db: Conn, order: OrderRow) {
  if (order.targetType === "group") {
    if (!order.accessGroupId) return null;
    const [listing] = await db.select({ slug: commerceStripeGroups.slug }).from(commerceStripeGroups).where(eq(commerceStripeGroups.accessGroupId, order.accessGroupId));
    return { subjectType: "group" as const, subjectId: order.accessGroupId, name: order.courseName, path: listing ? `/groups/${listing.slug}` : "/" };
  }
  return order.courseId ? { subjectType: "course" as const, subjectId: order.courseId, name: order.courseName, path: `/courses/${order.courseId}` } : null;
}

/** An order just held for review: admins hear about it the first time (a retry that still holds it stays quiet). */
async function held(tx: Tx, before: OrderRow, row: OrderRow) {
  // A payment of the other Stripe mode (a test checkout reaching a live deployment) is bookkeeping only: nobody is told.
  if (!before.reviewReason && row.reviewReason !== "mode_mismatch") {
    await recordOrderNeedsReview(tx, { communityId: row.communityId, orderId: row.id, actorId: row.actorId, name: row.courseName, reason: row.reviewReason ?? "unknown" });
  }
  return row;
}

/**
 * A paid session: the order becomes paid and the buyer's access is synced (a `purchase` enrollment or group membership;
 * a subscription's access then follows the subscription itself), recorded as `purchase.completed` (one-time course
 * purchases also as `course.purchased`); an order held for review tells the admins.
 * Idempotent; never grants an order already refunded or disputed (events can arrive in any order). A banned buyer
 * holds the order for review, and so does an order recovered from a session that did not pay our price.
 */
async function fulfill(tx: Tx, order: OrderRow, session: CheckoutSessionSnapshot, buyer: Buyer, event?: { id: string; created: number }) {
  const base = {
    paymentIntentId: session.paymentIntentId ?? order.paymentIntentId,
    subscriptionId: session.subscriptionId ?? order.subscriptionId,
    email: normalizePurchaseEmail(session.email) ?? order.email,
    amount: session.amountTotal ?? order.amount,
    currency: session.currency ?? order.currency,
    livemode: session.livemode,
    updatedAt: new Date(),
    ...eventStamp(event),
  };
  if (CLOSED.includes(order.status) || PAID.includes(order.status)) {
    const [row] = await tx.update(commerceStripeOrders).set({ paymentIntentId: base.paymentIntentId, subscriptionId: base.subscriptionId, updatedAt: base.updatedAt }).where(eq(commerceStripeOrders.id, order.id)).returning();
    return row!;
  }
  // Orders made at checkout carry our Price; recovered ones are checked once, then carry it too.
  const hasTarget = !!order.courseId || !!order.accessGroupId;
  const check = order.stripePriceId || !hasTarget ? null : await recoveredPriceCheck(tx, order, session);
  const verified = check?.ok ? { stripePriceId: check.priceId } : {};
  if (check && !check.ok) {
    const [row] = await tx
      .update(commerceStripeOrders)
      .set({ ...base, status: "needs_review", reviewReason: "amount_mismatch", paidAt: order.paidAt ?? new Date() })
      .where(eq(commerceStripeOrders.id, order.id))
      .returning();
    return held(tx, order, row!);
  }
  // Checked under the lock: the account may have been deleted after checkout began (or while this ran). Its email
  // stays scrubbed and nothing is granted or announced.
  if (buyer.status === "ok" && (await isDeletedMember(tx, buyer.actorId))) {
    const [row] = await tx
      .update(commerceStripeOrders)
      .set({ ...base, ...verified, email: null, status: "needs_review", reviewReason: "account_deleted", paidAt: order.paidAt ?? new Date() })
      .where(eq(commerceStripeOrders.id, order.id))
      .returning();
    return held(tx, order, row!);
  }
  if (buyer.status !== "ok" || !hasTarget) {
    const reviewReason = buyer.status === "banned" ? "banned" : buyer.status === "missing" ? buyer.reason : order.targetType === "group" ? "group_missing" : "course_missing";
    const [row] = await tx
      .update(commerceStripeOrders)
      .set({ ...base, ...verified, status: "needs_review", reviewReason, actorId: buyer.status === "banned" ? buyer.actorId : order.actorId, paidAt: order.paidAt ?? new Date() })
      .where(eq(commerceStripeOrders.id, order.id))
      .returning();
    return held(tx, order, row!);
  }
  const [row] = await tx
    .update(commerceStripeOrders)
    .set({ ...base, ...verified, status: "paid", reviewReason: null, actorId: buyer.actorId, accountCreated: order.accountCreated || buyer.newAccount, paidAt: order.paidAt ?? new Date() })
    .where(eq(commerceStripeOrders.id, order.id))
    .returning();
  // Only a checkout that created the account links its Customer: a payment email is not proven to be the payer's, so a
  // guest who typed an existing member's address must not hand that member the payer's billing portal.
  if (row!.mode === "subscription" && buyer.newAccount) await linkCustomer(tx, order.communityId, buyer.actorId, session.customerId, session.livemode);
  await syncActorAccess(tx, order.communityId, buyer.actorId);
  const subject = await purchaseSubject(tx, row!);
  if (subject) {
    await recordPurchaseCompleted(tx, {
      ...subject,
      communityId: order.communityId,
      actorId: buyer.actorId,
      orderId: order.id,
      mode: row!.mode,
      amount: row!.amount,
      currency: row!.currency,
      email: row!.email,
      locale: row!.locale ?? session.metadata.locale,
      newAccount: buyer.newAccount,
      guest: row!.guest,
      provider: PROVIDER,
    });
  }
  if (order.courseId && row!.mode === "payment") {
    await recordCoursePurchased(tx, {
      communityId: order.communityId,
      courseId: order.courseId,
      actorId: buyer.actorId,
      orderId: order.id,
      amount: row!.amount,
      currency: row!.currency,
      newAccount: buyer.newAccount,
      provider: PROVIDER,
    });
  }
  return row!;
}

/** Whether a payment was made in the other Stripe mode than the configured key's (unknown without a key: no). */
async function otherMode(db: Conn, communityId: string, livemode: boolean, mainSlug?: string) {
  const keyMode = await keyLivemode(db, communityId, mainSlug);
  return keyMode !== null && keyMode !== livemode;
}

/** A completed (or async-succeeded) session, from a webhook or reconcile. */
async function completeSession(db: Db, communityId: string, session: CheckoutSessionSnapshot, event?: Stripe.Event, injected?: CommerceStripeClient, mainSlug?: string): Promise<EventResult> {
  if (session.paymentStatus !== "paid" && session.paymentStatus !== "no_payment_required") {
    // Delayed payment methods: the order stays pending until async_payment_succeeded.
    return withCommunityLock(db, communityId, async (tx) => {
      if (event && !(await claimEvent(tx, communityId, event))) return { duplicate: true };
      const order = await ensureOrder(tx, communityId, session);
      if (!order) return { ignored: true };
      await tx.update(commerceStripeOrders).set({ paymentIntentId: session.paymentIntentId ?? order.paymentIntentId, updatedAt: new Date() }).where(eq(commerceStripeOrders.id, order.id));
      return { orderId: order.id, status: order.status };
    });
  }
  if (event && (await eventSeen(db, communityId, event.id))) return { duplicate: true };
  const known = await orderBySession(db, session.id);
  if (known && known.communityId !== communityId) return { ignored: true };
  if (!known && session.metadata.community_id !== communityId) return { ignored: true };
  // Finding or creating the buyer's account happens outside the lock (it has its own transactions and is idempotent).
  // A recovered session that did not pay our price touches no account (fulfil then holds it for review).
  // A session of the other Stripe mode touches no account either: it is held as `mode_mismatch`.
  const unpriced = (!known || !known.stripePriceId) && !(await recoveredPriceCheck(db, known ?? targetOfSession(communityId, session), session)).ok;
  const buyer =
    known && (CLOSED.includes(known.status) || PAID.includes(known.status))
      ? ({ status: "missing", reason: "unused" } as Buyer)
      : await otherMode(db, communityId, session.livemode, mainSlug)
        ? ({ status: "missing", reason: "mode_mismatch" } as Buyer)
        : unpriced
          ? ({ status: "missing", reason: "amount_mismatch" } as Buyer)
          : await resolveBuyer(db, communityId, known, session);
  const result = await withCommunityLock(db, communityId, async (tx) => {
    if (event && !(await claimEvent(tx, communityId, event))) return { duplicate: true } as EventResult & { row?: OrderRow };
    const order = await ensureOrder(tx, communityId, session);
    if (!order) return { ignored: true } as EventResult & { row?: OrderRow };
    const row = await fulfill(tx, order, session, buyer, event && { id: event.id, created: event.created });
    return { orderId: row.id, status: row.status, row } as EventResult & { row?: OrderRow };
  });
  const { row, ...out } = result;
  // A subscription checkout: read the subscription now (its own events may have come first, with no member to grant).
  if (row && row.mode === "subscription" && row.status === "paid" && row.subscriptionId && row.actorId) {
    try {
      await syncSubscription(db, communityId, row.subscriptionId, { hints: { actorId: row.actorId, checkoutSessionId: row.checkoutSessionId, linkCustomer: !row.guest || row.accountCreated }, injected, mainSlug });
    } catch (error) {
      // The order is paid and committed but the subscription is not bound yet. Forget the event so Stripe's retry runs
      // this again instead of being answered as a duplicate (nothing else would bind it until its next event).
      if (event) await releaseEvent(db, communityId, event.id);
      throw error;
    }
    return { ...out, subscriptionId: row.subscriptionId };
  }
  return out;
}

type ChargeFacts = { paymentIntentId: string | null; amount: number; amountRefunded: number; refunded: boolean; receiptUrl: string | null };

/**
 * The order a charge or dispute belongs to. When the completion event has not arrived yet (events are not ordered),
 * Stripe is asked which Checkout Session made the payment, and the order is recorded from it first. Subscription
 * invoices have no session of their own: they are not orders, and the subscription's status decides their access.
 */
async function orderForPayment(db: Db, communityId: string, paymentIntentId: string, injected?: CommerceStripeClient, mainSlug?: string) {
  const known = await orderByPaymentIntent(db, communityId, paymentIntentId);
  if (known) return { order: known, session: null };
  const client = await resolveClient(db, communityId, injected, mainSlug);
  let session: CheckoutSessionSnapshot | null = null;
  await stripeCall(async () => {
    for await (const s of client.listCheckoutSessions({ paymentIntent: paymentIntentId })) {
      session = s;
      break;
    }
  });
  return { order: null, session: session as CheckoutSessionSnapshot | null };
}

/** charge.refunded: a full refund takes the course or group back (unless the buyer has it another way); a partial one is only marked. */
async function applyRefund(db: Db, communityId: string, charge: ChargeFacts, event: Stripe.Event | undefined, injected?: CommerceStripeClient, mainSlug?: string): Promise<EventResult> {
  if (!charge.paymentIntentId) return { ignored: true };
  if (event && (await eventSeen(db, communityId, event.id))) return { duplicate: true };
  const { session } = await orderForPayment(db, communityId, charge.paymentIntentId, injected, mainSlug);
  return withCommunityLock(db, communityId, async (tx) => {
    if (event && !(await claimEvent(tx, communityId, event))) return { duplicate: true };
    const order = (await orderByPaymentIntent(tx, communityId, charge.paymentIntentId!)) ?? (session ? await ensureOrder(tx, communityId, session) : null);
    if (!order) return { ignored: true };
    if (order.status === "refunded" || charge.amountRefunded <= order.amountRefunded) return { orderId: order.id, status: order.status };
    const full = charge.refunded || charge.amountRefunded >= order.amount;
    const wasGranted = PAID.includes(order.status);
    const status: OrderStatus = full ? "refunded" : order.status === "disputed" || order.status === "needs_review" ? order.status : wasGranted ? "partially_refunded" : order.status;
    const [row] = await tx
      .update(commerceStripeOrders)
      .set({
        status,
        amountRefunded: charge.amountRefunded,
        paymentIntentId: charge.paymentIntentId,
        refundedAt: full ? new Date() : order.refundedAt,
        receiptUrl: charge.receiptUrl ?? order.receiptUrl,
        updatedAt: new Date(),
        ...eventStamp(event),
      })
      .where(eq(commerceStripeOrders.id, order.id))
      .returning();
    const revoked = full && order.actorId ? revokedTarget(order, await syncActorAccess(tx, communityId, order.actorId)) : false;
    const subject = full && wasGranted && order.actorId ? await purchaseSubject(tx, order) : null;
    if (subject && order.actorId) {
      await recordPurchaseRefunded(tx, {
        ...subject,
        communityId,
        actorId: order.actorId,
        orderId: order.id,
        mode: order.mode,
        amount: order.amount,
        amountRefunded: charge.amountRefunded,
        currency: order.currency,
        email: order.email,
        locale: order.locale,
        provider: PROVIDER,
      });
    }
    if (order.courseId && order.actorId) {
      await recordCourseRefunded(tx, {
        communityId,
        courseId: order.courseId,
        actorId: order.actorId,
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        amountRefunded: charge.amountRefunded,
        kind: full ? "refund" : "partial_refund",
        revoked,
        provider: PROVIDER,
      });
    }
    return { orderId: row!.id, status: row!.status };
  });
}

/** Whether syncing took this order's course or group away. */
const revokedTarget = (order: OrderRow, sync: { revoked: { type: string; id: string }[] }) =>
  sync.revoked.some((t) => (t.type === "course" ? t.id === order.courseId : t.id === order.accessGroupId));

/** charge.dispute.created: the order is marked disputed and its course or group taken back (it can be granted by hand). */
async function applyDispute(db: Db, communityId: string, paymentIntentId: string | null, event: Stripe.Event | undefined, injected?: CommerceStripeClient, mainSlug?: string): Promise<EventResult> {
  if (!paymentIntentId) return { ignored: true };
  if (event && (await eventSeen(db, communityId, event.id))) return { duplicate: true };
  const { session } = await orderForPayment(db, communityId, paymentIntentId, injected, mainSlug);
  return withCommunityLock(db, communityId, async (tx) => {
    if (event && !(await claimEvent(tx, communityId, event))) return { duplicate: true };
    const order = (await orderByPaymentIntent(tx, communityId, paymentIntentId)) ?? (session ? await ensureOrder(tx, communityId, session) : null);
    if (!order) return { ignored: true };
    if (order.status === "disputed" || order.status === "refunded") return { orderId: order.id, status: order.status };
    const [row] = await tx
      .update(commerceStripeOrders)
      .set({ status: "disputed", paymentIntentId, updatedAt: new Date(), ...eventStamp(event) })
      .where(eq(commerceStripeOrders.id, order.id))
      .returning();
    if (order.actorId) {
      const revoked = revokedTarget(order, await syncActorAccess(tx, communityId, order.actorId));
      if (order.courseId) {
        await recordCourseRefunded(tx, {
          communityId,
          courseId: order.courseId,
          actorId: order.actorId,
          orderId: order.id,
          amount: order.amount,
          currency: order.currency,
          amountRefunded: order.amountRefunded,
          kind: "dispute",
          revoked,
          provider: PROVIDER,
        });
      }
    }
    return { orderId: row!.id, status: row!.status };
  });
}

/** Failed delayed payment or an expired session: a pending order is closed; anything later is left alone. */
async function closePending(db: Db, communityId: string, session: CheckoutSessionSnapshot, status: "failed" | "expired", event: Stripe.Event): Promise<EventResult> {
  return withCommunityLock(db, communityId, async (tx) => {
    if (!(await claimEvent(tx, communityId, event))) return { duplicate: true };
    const order = await ensureOrder(tx, communityId, session);
    if (!order) return { ignored: true };
    if (order.status !== "pending") return { orderId: order.id, status: order.status };
    const [row] = await tx.update(commerceStripeOrders).set({ status, updatedAt: new Date(), ...eventStamp(event) }).where(eq(commerceStripeOrders.id, order.id)).returning();
    return { orderId: row!.id, status: row!.status };
  });
}

const paymentIntentOf = (value: unknown) => (typeof value === "string" ? value : value && typeof value === "object" && "id" in value ? String((value as { id: string }).id) : null);

/** Applies one verified Stripe event to this community's orders and subscriptions. Unknown types are acknowledged and ignored. */
export async function processEvent(db: Db, communityId: string, event: Stripe.Event, injected?: CommerceStripeClient, mainSlug?: string): Promise<EventResult> {
  await db
    .update(commerceStripeConfig)
    .set({ lastWebhookAt: new Date(), lastWebhookType: event.type })
    .where(eq(commerceStripeConfig.communityId, communityId));
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      return completeSession(db, communityId, normalizeCheckoutSession(event.data.object as Stripe.Checkout.Session), event, injected, mainSlug);
    case "checkout.session.async_payment_failed":
      return closePending(db, communityId, normalizeCheckoutSession(event.data.object as Stripe.Checkout.Session), "failed", event);
    case "checkout.session.expired":
      return closePending(db, communityId, normalizeCheckoutSession(event.data.object as Stripe.Checkout.Session), "expired", event);
    case "charge.refunded": {
      const charge = event.data.object as Stripe.Charge;
      return applyRefund(
        db,
        communityId,
        { paymentIntentId: paymentIntentOf(charge.payment_intent), amount: charge.amount, amountRefunded: charge.amount_refunded, refunded: charge.refunded, receiptUrl: charge.receipt_url ?? null },
        event,
        injected,
        mainSlug,
      );
    }
    case "charge.dispute.created": {
      const dispute = event.data.object as Stripe.Dispute;
      return applyDispute(db, communityId, paymentIntentOf(dispute.payment_intent), event, injected, mainSlug);
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const id = (event.data.object as Stripe.Subscription).id;
      if (!id) return { ignored: true };
      return syncSubscription(db, communityId, id, { event, injected, mainSlug });
    }
    case "invoice.paid":
    case "invoice.payment_failed": {
      const id = invoiceSubscriptionId(event.data.object as Stripe.Invoice);
      if (!id) return { ignored: true };
      return syncSubscription(db, communityId, id, { event, injected, mainSlug });
    }
    default:
      return { ignored: true };
  }
}

/**
 * Recovers what lost webhooks missed: paid sessions of the last `days` days that name this community. Each payment's
 * charge is read first, so a refund or dispute whose webhook was lost is applied (and never granted).
 */
export async function reconcile(db: Db, communityId: string, days: number, injected?: CommerceStripeClient, mainSlug?: string) {
  const client = await resolveClient(db, communityId, injected, mainSlug);
  const since = Math.floor(Date.now() / 1000) - days * 86_400;
  const sessions: CheckoutSessionSnapshot[] = [];
  await stripeCall(async () => {
    for await (const s of client.listCheckoutSessions({ createdGte: since })) {
      if (s.metadata.community_id === communityId && (s.paymentStatus === "paid" || s.paymentStatus === "no_payment_required")) sessions.push(s);
    }
  });
  let fulfilled = 0;
  for (const session of sessions) {
    const charge = session.paymentIntentId ? await stripeCall(() => client.retrievePaymentCharge(session.paymentIntentId!)) : null;
    const before = await orderBySession(db, session.id);
    if (charge?.disputed) {
      await ensureOrderOnly(db, communityId, session);
      await applyDispute(db, communityId, session.paymentIntentId, undefined, injected, mainSlug);
      continue;
    }
    if (charge && (charge.refunded || (session.amountTotal !== null && charge.amountRefunded >= session.amountTotal))) {
      await ensureOrderOnly(db, communityId, session);
      await applyRefund(db, communityId, { paymentIntentId: session.paymentIntentId, amount: charge.amount, amountRefunded: charge.amountRefunded, refunded: true, receiptUrl: charge.receiptUrl }, undefined, injected, mainSlug);
      continue;
    }
    const result = await completeSession(db, communityId, session, undefined, injected, mainSlug);
    if (result.status === "paid" && before?.status !== "paid") fulfilled++;
    if (charge && charge.amountRefunded > 0) {
      await applyRefund(db, communityId, { paymentIntentId: session.paymentIntentId, amount: charge.amount, amountRefunded: charge.amountRefunded, refunded: false, receiptUrl: charge.receiptUrl }, undefined, injected, mainSlug);
    }
  }
  return { checked: sessions.length, fulfilled };
}

/** Records the order for a session (pending) without fulfilling it, with its payment intent. */
async function ensureOrderOnly(db: Db, communityId: string, session: CheckoutSessionSnapshot) {
  await withCommunityLock(db, communityId, async (tx) => {
    const order = await ensureOrder(tx, communityId, session);
    if (order && !order.paymentIntentId && session.paymentIntentId) {
      await tx.update(commerceStripeOrders).set({ paymentIntentId: session.paymentIntentId, updatedAt: new Date() }).where(eq(commerceStripeOrders.id, order.id));
    }
  });
}

/** Runs fulfilment again for an order held for review (e.g. a ban was lifted, the course restored). */
export async function retryOrder(db: Db, communityId: string, orderId: string, injected?: CommerceStripeClient, mainSlug?: string) {
  const [order] = await db.select().from(commerceStripeOrders).where(and(eq(commerceStripeOrders.id, orderId), eq(commerceStripeOrders.communityId, communityId)));
  if (!order) throw new DomainError("NOT_FOUND", "Order not found", "ORDER_NOT_FOUND");
  if (order.status !== "needs_review") return order;
  const session: CheckoutSessionSnapshot = {
    id: order.checkoutSessionId,
    paymentStatus: "paid",
    status: "complete",
    mode: order.mode,
    paymentIntentId: order.paymentIntentId,
    subscriptionId: order.subscriptionId,
    customerId: null,
    clientReferenceId: null,
    email: order.email,
    name: null,
    amountTotal: order.amount,
    currency: order.currency,
    metadata: {},
    livemode: order.livemode,
    created: 0,
  };
  // An order recovered at a price below the course's stays held (grant it by hand); no account is touched.
  if (!order.stripePriceId && !(await recoveredPriceCheck(db, order, session)).ok) return order;
  if (await otherMode(db, communityId, order.livemode, mainSlug)) return order;
  // A banned actor recorded on the order is re-checked, then the email decides.
  const buyer = await resolveBuyer(db, communityId, order.reviewReason === "banned" ? { ...order, actorId: order.guest ? null : order.actorId } : order, session);
  const row = await withCommunityLock(db, communityId, async (tx) => {
    const [current] = await tx.select().from(commerceStripeOrders).where(eq(commerceStripeOrders.id, orderId));
    // A refund, dispute or another retry may have landed meanwhile: only an order still held is fulfilled.
    if (!current || current.status !== "needs_review") return current!;
    return fulfill(tx, { ...current, status: "pending" }, session, buyer);
  });
  if (row?.mode === "subscription" && row.status === "paid" && row.subscriptionId && row.actorId) {
    await syncSubscription(db, communityId, row.subscriptionId, { hints: { actorId: row.actorId, checkoutSessionId: row.checkoutSessionId, linkCustomer: !row.guest || row.accountCreated }, injected, mainSlug });
  }
  return row;
}

// --- Orders ----------------------------------------------------------------------------------------

export const stripeDashboardUrl = (order: Pick<OrderRow, "paymentIntentId" | "livemode">) =>
  order.paymentIntentId ? `https://dashboard.stripe.com/${order.livemode ? "" : "test/"}payments/${order.paymentIntentId}` : null;

const orderFilter = (communityId: string, f: { courseId?: string; status?: OrderStatus }) =>
  and(eq(commerceStripeOrders.communityId, communityId), f.courseId ? eq(commerceStripeOrders.courseId, f.courseId) : undefined, f.status ? eq(commerceStripeOrders.status, f.status) : undefined);

export async function listOrders(db: Conn, communityId: string, f: { courseId?: string; status?: OrderStatus; limit: number; offset: number }) {
  const where = orderFilter(communityId, f);
  const [rows, [total]] = await Promise.all([
    db
      .select({ order: commerceStripeOrders, displayName: core.actors.displayName, actorEmail: core.actors.email })
      .from(commerceStripeOrders)
      .leftJoin(core.actors, eq(core.actors.id, commerceStripeOrders.actorId))
      .where(where)
      .orderBy(desc(commerceStripeOrders.createdAt), desc(commerceStripeOrders.id))
      .limit(f.limit)
      .offset(f.offset),
    db.select({ n: count() }).from(commerceStripeOrders).where(where),
  ]);
  return { items: rows.map(presentOrder), total: total?.n ?? 0 };
}

export function presentOrder(r: { order: OrderRow; displayName: string | null; actorEmail: string | null }) {
  const o = r.order;
  return {
    id: o.id,
    createdAt: o.createdAt,
    paidAt: o.paidAt,
    refundedAt: o.refundedAt,
    status: o.status,
    reviewReason: o.reviewReason,
    buyer: { actorId: o.actorId, displayName: r.displayName, email: o.email ?? r.actorEmail },
    course: { id: o.targetType === "group" ? null : o.courseId, name: o.courseName },
    group: o.targetType === "group" ? { id: o.accessGroupId, name: o.courseName } : null,
    mode: o.mode,
    amount: o.amount,
    amountRefunded: o.amountRefunded,
    currency: o.currency,
    priceDisplay: formatPrice(o.amount, o.currency),
    guest: o.guest,
    livemode: o.livemode,
    checkoutSessionId: o.checkoutSessionId,
    paymentIntentId: o.paymentIntentId,
    stripeUrl: stripeDashboardUrl(o),
    receiptUrl: o.receiptUrl,
  };
}

export async function getOrder(db: Conn, communityId: string, orderId: string) {
  const [row] = await db
    .select({ order: commerceStripeOrders, displayName: core.actors.displayName, actorEmail: core.actors.email })
    .from(commerceStripeOrders)
    .leftJoin(core.actors, eq(core.actors.id, commerceStripeOrders.actorId))
    .where(and(eq(commerceStripeOrders.id, orderId), eq(commerceStripeOrders.communityId, communityId)));
  if (!row) throw new DomainError("NOT_FOUND", "Order not found", "ORDER_NOT_FOUND");
  return presentOrder(row);
}

/** A CSV cell: quoted, with spreadsheet formulas neutralized. */
const csvCell = (value: unknown) => {
  let s = value === null || value === undefined ? "" : value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replaceAll('"', '""')}"`;
};

/** An amount in minor units as a plain decimal in the currency's own digits ("49.00", JPY "5000"). */
function majorUnits(amount: number, currency: string) {
  try {
    const digits = new Intl.NumberFormat("en", { style: "currency", currency: currency.toUpperCase() }).resolvedOptions().maximumFractionDigits ?? 2;
    return (amount / 10 ** digits).toFixed(digits);
  } catch {
    return (amount / 100).toFixed(2);
  }
}

export async function exportOrders(db: Conn, communityId: string, f: { courseId?: string; status?: OrderStatus }) {
  const { items } = await listOrders(db, communityId, { ...f, limit: 100_000, offset: 0 });
  const header = ["created_at", "paid_at", "refunded_at", "order_id", "status", "buyer_name", "buyer_email", "course", "kind", "amount", "amount_refunded", "currency", "guest", "livemode", "payment_intent", "checkout_session", "stripe_url"];
  const lines = items.map((o) =>
    [o.createdAt, o.paidAt, o.refundedAt, o.id, o.status, o.buyer.displayName, o.buyer.email, o.course.name, o.group ? `group_${o.mode}` : `course_${o.mode}`, majorUnits(o.amount, o.currency), majorUnits(o.amountRefunded, o.currency), o.currency, o.guest, o.livemode, o.paymentIntentId, o.checkoutSessionId, o.stripeUrl]
      .map(csvCell)
      .join(","),
  );
  return { filename: `orders-${new Date().toISOString().slice(0, 10)}.csv`, contentType: "text/csv" as const, csv: [header.join(","), ...lines].join("\r\n") + "\r\n" };
}

/**
 * The member's own one-time orders (pending checkouts that never completed are left out). The first payment of a
 * subscription is not listed here: subscriptions are (see `mySubscriptions`).
 */
export async function myPurchases(db: Conn, communityId: string, actorId: string) {
  const livemode = await keyLivemode(db, communityId);
  const rows = await db
    .select({ order: commerceStripeOrders, slug: core.courses.slug, groupSlug: commerceStripeGroups.slug })
    .from(commerceStripeOrders)
    .leftJoin(core.courses, eq(core.courses.spaceId, commerceStripeOrders.courseId))
    .leftJoin(commerceStripeGroups, eq(commerceStripeGroups.accessGroupId, commerceStripeOrders.accessGroupId))
    .where(
      and(
        eq(commerceStripeOrders.communityId, communityId),
        eq(commerceStripeOrders.actorId, actorId),
        eq(commerceStripeOrders.mode, "payment"),
        sql`${commerceStripeOrders.status} not in ('pending', 'expired', 'failed')`,
        livemode === null ? undefined : eq(commerceStripeOrders.livemode, livemode),
      ),
    )
    .orderBy(desc(commerceStripeOrders.createdAt));
  return rows.map(({ order: o, slug, groupSlug }) => ({
    orderId: o.id,
    createdAt: o.createdAt,
    paidAt: o.paidAt,
    status: o.status,
    course: { id: o.targetType === "group" ? null : o.courseId, name: o.courseName, slug: o.targetType === "group" ? null : slug },
    group: o.targetType === "group" ? { id: o.accessGroupId, name: o.courseName, slug: groupSlug ?? null } : null,
    amount: o.amount,
    amountRefunded: o.amountRefunded,
    currency: o.currency,
    priceDisplay: formatPrice(o.amount, o.currency),
    receiptUrl: o.receiptUrl,
  }));
}

/** Guests sign in once from the success page, within this time after paying. */
export const CLAIM_WINDOW_MS = 60 * 60_000;

/** The order status the success page polls (by Checkout Session id): no buyer data. */
export async function publicOrderStatus(db: Conn, sessionId: string) {
  const [row] = await db
    .select({ order: commerceStripeOrders, slug: core.courses.slug, groupSlug: commerceStripeGroups.slug })
    .from(commerceStripeOrders)
    .leftJoin(core.courses, eq(core.courses.spaceId, commerceStripeOrders.courseId))
    .leftJoin(commerceStripeGroups, eq(commerceStripeGroups.accessGroupId, commerceStripeOrders.accessGroupId))
    .where(eq(commerceStripeOrders.checkoutSessionId, sessionId));
  if (!row) throw new DomainError("NOT_FOUND", "Order not found", "ORDER_NOT_FOUND");
  const o = row.order;
  const isGroup = o.targetType === "group";
  return {
    status: o.status,
    mode: o.mode,
    course: { id: isGroup ? null : o.courseId, slug: isGroup ? null : row.slug, name: o.courseName },
    group: isGroup ? { id: o.accessGroupId, slug: row.groupSlug ?? null, name: o.courseName } : null,
    claimable: o.status === "paid" && o.accountCreated && !!o.claimHash && !o.claimedAt && !!o.paidAt && Date.now() - o.paidAt.getTime() < CLAIM_WINDOW_MS,
  };
}

/**
 * Exchanges a guest's one-time claim secret (from their success URL) for the user to sign in: once, within an hour of
 * paying, for a paid order only, and only into an account this very purchase made that nobody has used since. Returns
 * the Better Auth user id. The payment email is not proven to be the payer's, so:
 * - an account that existed before (whoever owns that email), a pre-created member (the purchase then goes on it with
 *   no account at all, see `ensurePurchaser`), or any member above plain `member` is never handed out;
 * - the account must still have an unverified email, no password or other sign-in method and no session;
 * - the session issued is a one-day, never-extended one, and verifying the email later revokes it (@terminus/auth).
 */
export async function claimOrder(db: Db, sessionId: string, claim: string) {
  const invalid = new DomainError("BAD_REQUEST", "This sign-in link is invalid or has expired; sign in with your payment email", "PURCHASE_LOGIN_LINK_INVALID");
  const order = await orderBySession(db, sessionId);
  if (!order?.claimHash || order.claimedAt || order.status !== "paid" || !order.paidAt || !order.actorId || !order.accountCreated) throw invalid;
  if (Date.now() - order.paidAt.getTime() >= CLAIM_WINDOW_MS) throw invalid;
  const expected = Buffer.from(order.claimHash, "hex");
  const given = Buffer.from(sha256(claim), "hex");
  if (!timingSafe(expected, given)) throw invalid;
  const [buyer] = await db
    .select({
      userId: core.actors.userId,
      status: core.actors.status,
      role: core.actors.role,
      emailVerified: core.users.emailVerified,
      userCreatedAt: core.users.createdAt,
      used: sql<boolean>`exists (select 1 from ${core.accounts} where ${core.accounts.userId} = ${core.users.id}) or exists (select 1 from ${core.sessions} where ${core.sessions.userId} = ${core.users.id})`,
    })
    .from(core.actors)
    .innerJoin(core.users, eq(core.users.id, core.actors.userId))
    .where(eq(core.actors.id, order.actorId));
  if (!buyer?.userId || buyer.status !== "active" || buyer.role !== "member" || buyer.emailVerified || buyer.used) throw invalid;
  // Made by this purchase: after the checkout started.
  if (buyer.userCreatedAt.getTime() < order.createdAt.getTime()) throw invalid;
  const [used] = await db
    .update(commerceStripeOrders)
    .set({ claimedAt: new Date() })
    .where(and(eq(commerceStripeOrders.id, order.id), sql`${commerceStripeOrders.claimedAt} is null`))
    .returning();
  if (!used) throw invalid;
  return { userId: buyer.userId, courseId: order.targetType === "group" ? null : order.courseId, accessGroupId: order.targetType === "group" ? order.accessGroupId : null };
}

function timingSafe(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}
