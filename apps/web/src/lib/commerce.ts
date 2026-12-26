import { i18n, type MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { currentLocale, errorMessage, intlTag } from "@terminus/client";
import { client } from "@/lib/api";
import { currencyDigits } from "@/lib/money";
import type { BadgeTone } from "@/components/ui/badge";

/**
 * Selling courses (the optional `commerce-stripe` module). The web app is open core and cannot import the module, so
 * the shapes are mirrored here from modules/commerce-stripe/src/contract.ts and the procedures are called through the
 * same oRPC link (`/rpc/commerce-stripe/...`). Without the module those calls answer 404 (`useCommerceEnabled`).
 * Public sales-page shapes mirror PublicCourseCard / PublicCourseDetail in @terminus/contract.
 */

export const ORDER_STATUSES = ["pending", "paid", "partially_refunded", "refunded", "disputed", "failed", "expired", "needs_review"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export type CommerceConfig = {
  stripeKeyEnv: string;
  webhookSecretEnv: string;
  automaticTax: boolean;
  collectBillingAddress: boolean;
  /** The deployment's currency: new group prices and subscription plans are made in it. */
  currency: string;
  /** Days a past-due subscription keeps access while Stripe retries the card (0: none). */
  pastDueGraceDays: number;
};
/** setConfig input: currency and grace days stay unchanged when left out. */
export type CommerceConfigInput = Omit<CommerceConfig, "currency" | "pastDueGraceDays"> & { currency?: string; pastDueGraceDays?: number };

export type AccountStatus = {
  configured: boolean;
  keyPresent: boolean;
  webhookSecretPresent: boolean;
  restrictedKey: boolean;
  livemode: boolean | null;
  connected: boolean;
  account: { id: string; name: string | null } | null;
  error: string | null;
  webhookUrl: string;
  webhookEvents: string[];
  lastWebhookAt: Date | null;
  lastWebhookType: string | null;
  automaticTax: boolean;
  collectBillingAddress: boolean;
  /** Where the secret key comes from: the environment variable the config names, or the settings center. */
  keySource?: "env" | "settings" | null;
  currency: string;
  pastDueGraceDays: number;
};

export type CoursePrice = {
  courseId: string;
  courseName: string;
  courseSlug: string | null;
  courseAccess: string;
  amount: number;
  currency: string;
  priceDisplay: string;
  allowPromotionCodes: boolean;
  active: boolean;
  stripeProductId: string | null;
  stripePriceId: string;
  updatedAt: Date;
};

export type SetPriceInput = { courseId: string; amount?: number; currency?: string; priceId?: string; allowPromotionCodes?: boolean; active?: boolean };

export type Order = {
  id: string;
  createdAt: Date;
  paidAt: Date | null;
  refundedAt: Date | null;
  status: OrderStatus;
  reviewReason: string | null;
  buyer: { actorId: string | null; displayName: string | null; email: string | null };
  /** A course (`id` its course id), or for group orders the group's name with a null id (see `group`). */
  course: { id: string | null; name: string };
  /** Set for orders of an access group. */
  group: { id: string | null; name: string } | null;
  /** `payment` (one-time) or `subscription` (the first payment of a subscription; renewals are in Stripe). */
  mode: "payment" | "subscription";
  amount: number;
  amountRefunded: number;
  currency: string;
  priceDisplay: string;
  guest: boolean;
  livemode: boolean;
  checkoutSessionId: string;
  paymentIntentId: string | null;
  stripeUrl: string | null;
  receiptUrl: string | null;
};

export type MyPurchase = {
  orderId: string;
  createdAt: Date;
  paidAt: Date | null;
  status: OrderStatus;
  course: { id: string | null; name: string; slug: string | null };
  /** Set for one-time purchases of an access group. */
  group: { id: string | null; name: string; slug: string | null } | null;
  amount: number;
  amountRefunded: number;
  currency: string;
  priceDisplay: string;
  receiptUrl: string | null;
};

// --- Groups and plans ----------------------------------------------------------------------------

export const GROUP_MODES = ["free", "subscription", "one_time"] as const;
export type GroupMode = (typeof GROUP_MODES)[number];
export type PlanInterval = "month" | "year" | "one_time";

/** A way to pay for a group or a course: monthly, yearly (subscriptions) or once. */
export type Plan = { id: string; interval: PlanInterval; amount: number; currency: string; priceDisplay: string };
/** A plan as admins see it (archived plans still grant to their subscribers). */
export type AdminPlan = Plan & { active: boolean; adopted: boolean; stripePriceId: string; stripeProductId: string | null; subscribers: number };

export type GroupSpace = { id: string; name: string; emoji: string | null; type: string };

export type GroupListing = {
  mode: GroupMode;
  slug: string;
  publicSalesPage: boolean;
  subtitle: string | null;
  highlights: string[];
  active: boolean;
  allowPromotionCodes: boolean;
};

/** An access group as the admin sells it: the core group, its listing (null: not listed) and plans. */
export type AdminGroup = {
  accessGroupId: string;
  name: string;
  description: string | null;
  memberCount: number;
  spaces: (GroupSpace & { visibility: "open" | "private" | "secret" })[];
  /** Spaces of the group anyone in the community can already open: selling them gates nothing. */
  openSpaceCount: number;
  listing: GroupListing | null;
  plans: AdminPlan[];
  /** Subscriptions still charging for this group's plans (active, trialing, past_due). The app never cancels them. */
  chargingSubscriptions: number;
};

/** A subscription that keeps billing for a group after its plans stop selling, it goes free or it is deleted. */
export type ChargingSubscription = {
  subscriptionId: string;
  member: { actorId: string | null; displayName: string | null; email: string | null };
  status: string;
  currentPeriodEnd: Date | null;
  /** Open it in the Stripe Dashboard to cancel it (the app never does). */
  stripeUrl: string;
};

export type SetGroupListingInput = {
  accessGroupId: string;
  mode: GroupMode;
  slug: string;
  publicSalesPage?: boolean;
  subtitle?: string | null;
  highlights?: string[];
  active?: boolean;
  allowPromotionCodes?: boolean;
};

/** Exactly one of accessGroupId / courseId; an amount (minor units, the deployment's currency) or an existing priceId. */
export type SetPlanInput = { accessGroupId?: string; courseId?: string; interval: PlanInterval; amount?: number; priceId?: string };

/** What the viewer has of a group. */
export type GroupAccess = {
  member: boolean;
  /** self (joined free), purchase (bought) or given (manual, default, invite, import, paywall); null when not a member. */
  source: "self" | "purchase" | "given" | null;
  subscription: { status: string; currentPeriodEnd: Date | null; cancelAtPeriodEnd: boolean; graceEndsAt: Date | null } | null;
};

/** A listed group as members (and visitors, on public pages) see it. */
export type PublicGroup = {
  accessGroupId: string;
  slug: string;
  name: string;
  description: string | null;
  subtitle: string | null;
  highlights: string[];
  mode: GroupMode;
  /** Active plans (empty for free groups). */
  plans: Plan[];
  /** Stripe is set up for this community (paid modes can be bought). */
  purchasable: boolean;
  /** Its spaces that are not secret. */
  spaces: GroupSpace[];
  community: { slug: string; name: string };
  publicSalesPage: boolean;
};
export type MemberGroup = PublicGroup & { access: GroupAccess };

export type SubscriptionTarget = { type: "group" | "course"; id: string; name: string; slug: string | null };

export type MySubscription = {
  subscriptionId: string;
  /** Stripe's status: active, trialing, past_due, canceled, unpaid, incomplete, incomplete_expired, paused. */
  status: string;
  /** Gives access now (past_due within the grace period counts). */
  entitled: boolean;
  targets: SubscriptionTarget[];
  interval: PlanInterval | null;
  priceDisplay: string | null;
  /** The renewal date, or the end of access after cancelling. */
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  /** Past due: access ends at this time unless the payment goes through. */
  graceEndsAt: Date | null;
};

export type AdminSubscription = MySubscription & {
  member: { actorId: string | null; displayName: string | null; email: string | null };
  customerId: string;
  livemode: boolean;
  stripeUrl: string;
  syncedAt: Date;
};

export type CheckoutResult = { url: string | null; alreadyOwned: boolean; courseUrl: string; orderId: string | null };

type OrderFilter = { courseId?: string; status?: OrderStatus };
type SubscriptionFilter = { status?: string; limit?: number; offset?: number };

/** A course or a group (exactly one), with the plan to buy (a course without a plan: its one-time price). */
export type CheckoutInput = { courseId: string; accessGroupId?: never; planId?: string } | { accessGroupId: string; courseId?: never; planId?: string };

export type CommerceClient = {
  config: () => Promise<{ config: CommerceConfig | null }>;
  setConfig: (input: CommerceConfigInput) => Promise<{ config: CommerceConfig }>;
  account: () => Promise<AccountStatus>;
  prices: () => Promise<{ items: CoursePrice[] }>;
  setPrice: (input: SetPriceInput) => Promise<CoursePrice>;
  removePrice: (input: { courseId: string }) => Promise<{ ok: true }>;
  groups: () => Promise<{ items: AdminGroup[] }>;
  groupSubscriptions: (input: { accessGroupId: string }) => Promise<{ items: ChargingSubscription[]; total: number }>;
  setGroupListing: (input: SetGroupListingInput) => Promise<AdminGroup>;
  coursePlans: (input: { courseId: string }) => Promise<{ items: AdminPlan[] }>;
  setPlan: (input: SetPlanInput) => Promise<AdminPlan>;
  removePlan: (input: { planId: string }) => Promise<{ ok: true }>;
  subscriptions: (input: SubscriptionFilter) => Promise<{ items: AdminSubscription[]; total: number }>;
  importSubscriptions: () => Promise<{ checked: number; imported: number; unmatched: number }>;
  catalog: () => Promise<{ items: MemberGroup[] }>;
  group: (input: { slug: string }) => Promise<MemberGroup>;
  spaceOffers: (input: { spaceId: string }) => Promise<{ items: MemberGroup[] }>;
  joinGroup: (input: { accessGroupId: string }) => Promise<MemberGroup>;
  leaveGroup: (input: { accessGroupId: string }) => Promise<MemberGroup>;
  checkout: (input: CheckoutInput) => Promise<CheckoutResult>;
  purchases: () => Promise<{ items: MyPurchase[] }>;
  mySubscriptions: () => Promise<{ items: MySubscription[]; canManageBilling: boolean }>;
  billingPortal: (input: { returnPath?: string }) => Promise<{ url: string }>;
  orders: (input: OrderFilter & { limit?: number; offset?: number }) => Promise<{ items: Order[]; total: number }>;
  exportOrders: (input: OrderFilter) => Promise<{ filename: string; contentType: "text/csv"; csv: string }>;
  retryOrder: (input: { orderId: string }) => Promise<Order>;
  reconcile: (input: { days: number }) => Promise<{ checked: number; fulfilled: number }>;
};

/** The module's procedures over the app's oRPC link (same session cookie, same translated error messages). */
export const commerce = (client as unknown as { "commerce-stripe": CommerceClient })["commerce-stripe"];

/** Query keys for the module's reads. */
export const commerceKeys = {
  all: ["commerce-stripe"] as const,
  config: ["commerce-stripe", "config"] as const,
  account: ["commerce-stripe", "account"] as const,
  prices: ["commerce-stripe", "prices"] as const,
  purchases: ["commerce-stripe", "purchases"] as const,
  groups: ["commerce-stripe", "groups"] as const,
  groupSubscriptions: (accessGroupId: string) => ["commerce-stripe", "group-subscriptions", accessGroupId] as const,
  coursePlans: (courseId: string) => ["commerce-stripe", "course-plans", courseId] as const,
  subscriptions: (filter: SubscriptionFilter) => ["commerce-stripe", "subscriptions", filter] as const,
  mySubscriptions: ["commerce-stripe", "my-subscriptions"] as const,
  catalog: ["commerce-stripe", "catalog"] as const,
  group: (slug: string) => ["commerce-stripe", "group", slug] as const,
  spaceOffers: (spaceId: string) => ["commerce-stripe", "space-offers", spaceId] as const,
  orders: (filter: OrderFilter & { limit?: number; offset?: number }) => ["commerce-stripe", "orders", filter] as const,
};

const status = (error: unknown) => (error as { status?: number } | null)?.status;
/** The module is not installed in this deployment: its procedures are not routed (404). */
export const isModuleMissing = (error: unknown) => status(error) === 404 || (error as { code?: string } | null)?.code === "NOT_FOUND";

/**
 * The signed-in person has no active membership the API accepts yet (a join request waiting for approval, a
 * deactivated member): they buy like a visitor, and paying admits them.
 */
export const isNotMemberYet = (error: unknown) => {
  const code = (error as { code?: string } | null)?.code;
  return code === "PENDING_APPROVAL" || code === "UNAUTHORIZED" || status(error) === 401;
};

/**
 * Whether this deployment sells courses (the module is installed). Probes `purchases` (any signed-in member may call
 * it): a 404 means no module. Undefined while loading.
 */
export function useCommerceEnabled(): boolean | undefined {
  const probe = useQuery({ queryKey: commerceKeys.purchases, queryFn: () => commerce.purchases(), retry: false, staleTime: 5 * 60_000 });
  if (probe.isPending) return undefined;
  return !(probe.isError && isModuleMissing(probe.error));
}

/**
 * Sends the browser to Stripe Checkout for a member; returns the course URL instead when they already own it. `planId`
 * picks a subscription plan (null or left out: the course's one-time price).
 */
export async function startMemberCheckout(courseId: string, planId?: string | null) {
  const result = await commerce.checkout({ courseId, ...(planId ? { planId } : {}) });
  if (result.url) window.location.assign(result.url);
  return result;
}

/** Member checkout of a group's plan: sends the browser to Stripe Checkout, or returns alreadyOwned. */
export async function startGroupCheckout(accessGroupId: string, planId: string) {
  const result = await commerce.checkout({ accessGroupId, planId });
  if (result.url) window.location.assign(result.url);
  return result;
}

/** A table of messages read as plain strings in the active language (translated on each access, so read it during render). */
function translated<K extends string>(messages: Record<K, MessageDescriptor>): Record<K, string> {
  return new Proxy(messages, {
    get: (target, key) => (typeof key === "string" && Object.hasOwn(target, key) ? i18n._(target[key as K]) : undefined),
  }) as unknown as Record<K, string>;
}

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = translated<OrderStatus>({
  pending: msg`Awaiting payment`,
  paid: msg({ message: "Paid", context: "order status" }),
  partially_refunded: msg`Partially refunded`,
  refunded: msg({ message: "Refunded", context: "order status" }),
  disputed: msg`Disputed`,
  failed: msg`Payment failed`,
  expired: msg({ message: "Expired", context: "order status" }),
  needs_review: msg`Needs review`,
});

export const ORDER_STATUS_TONES: Record<OrderStatus, BadgeTone> = {
  pending: "neutral",
  paid: "success",
  partially_refunded: "warning",
  refunded: "neutral",
  disputed: "danger",
  failed: "danger",
  expired: "neutral",
  needs_review: "danger",
};

/** Why an order waits for a person (Order.reviewReason). */
export const REVIEW_REASON_LABELS: Record<string, string> = translated<string>({
  banned: msg`The payment email belongs to a banned member`,
  course_missing: msg`The course no longer exists`,
  group_missing: msg`The access group no longer exists`,
  no_email: msg`Stripe did not return a payment email`,
  amount_mismatch: msg`The amount paid does not match the price`,
  mode_mismatch: msg`Paid in the other Stripe mode (test or live) than the configured key`,
  account_deleted: msg`The buyer deleted their account before the payment completed`,
});

/** Shown for a review reason the app does not know (a newer server, or a reason only used internally). */
export const UNKNOWN_REVIEW_REASON = msg`Needs a manual check`;

/** A plan's billing interval as a short name ("Monthly", "Yearly", "One-time"). */
export const INTERVAL_LABELS: Record<PlanInterval, string> = translated<PlanInterval>({
  month: msg({ message: "Monthly", context: "billing interval" }),
  year: msg({ message: "Yearly", context: "billing interval" }),
  one_time: msg({ message: "One-time", context: "billing interval" }),
});

/** A price with its interval: "$9.00 / month", "$90.00 / year", or the price alone for one-time. */
export function planPrice(priceDisplay: string, interval: PlanInterval | null): string {
  const price = priceDisplay;
  if (interval === "month") return i18n._(msg`${price} / month`);
  if (interval === "year") return i18n._(msg`${price} / year`);
  return price;
}

/** A course's headline price: its first way to buy, with the interval when that is a subscription ("$29.00 / month"). */
export function coursePrice(offer: { amount: number | null; currency: string | null; options: CoursePurchaseOption[] }): string | null {
  const head = offer.options[0];
  if (head) return planPrice(formatPrice(head.amount, head.currency), head.interval);
  return offer.amount !== null && offer.currency ? formatPrice(offer.amount, offer.currency) : null;
}

/** Stripe's subscription statuses (MySubscription.status). */
export const SUBSCRIPTION_STATUS_LABELS: Record<string, string> = translated<string>({
  active: msg({ message: "Active", context: "subscription status" }),
  trialing: msg({ message: "Trial", context: "subscription status" }),
  past_due: msg({ message: "Past due", context: "subscription status" }),
  canceled: msg({ message: "Canceled", context: "subscription status" }),
  unpaid: msg({ message: "Unpaid", context: "subscription status" }),
  incomplete: msg({ message: "Incomplete", context: "subscription status" }),
  incomplete_expired: msg({ message: "Expired", context: "subscription status" }),
  paused: msg({ message: "Paused", context: "subscription status" }),
});
export const subscriptionStatusLabel = (status: string) => SUBSCRIPTION_STATUS_LABELS[status] ?? status;

export const SUBSCRIPTION_STATUS_TONES: Record<string, BadgeTone> = {
  active: "success",
  trialing: "neutral",
  past_due: "danger",
  unpaid: "danger",
  incomplete: "neutral",
  incomplete_expired: "neutral",
  canceled: "neutral",
  paused: "neutral",
};
export const subscriptionStatusTone = (status: string): BadgeTone => SUBSCRIPTION_STATUS_TONES[status] ?? "neutral";

/** How much a yearly plan saves against twelve monthly payments, as a fraction (0.17), or null when it saves nothing. */
export function yearlySaving(plans: { interval: PlanInterval; amount: number; currency: string }[]): number | null {
  const month = plans.find((p) => p.interval === "month");
  const year = plans.find((p) => p.interval === "year");
  if (!month || !year || month.currency !== year.currency || month.amount <= 0) return null;
  const saving = 1 - year.amount / (month.amount * 12);
  return saving >= 0.01 ? saving : null;
}

/** A member joins a free group: its spaces open at once, so every query refreshes. */
export function useJoinGroup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (accessGroupId: string) => commerce.joinGroup({ accessGroupId }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
}

/** Member checkout of a group plan as a mutation: redirects to Stripe, or refreshes every query when already a member. */
export function useBuyGroup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ accessGroupId, planId }: { accessGroupId: string; planId: string }) => startGroupCheckout(accessGroupId, planId),
    onSuccess: (r) => {
      if (r.alreadyOwned || !r.url) void queryClient.invalidateQueries();
    },
  });
}

export { currencyDigits, toMajor, toMinor } from "@/lib/money";
/** Minor units as a price in the active language: "$49.00", "49,00 €", "US$49.00". */
export const formatPrice = (amount: number, currency: string) =>
  new Intl.NumberFormat(intlTag(), { style: "currency", currency: currency.toUpperCase() }).format(amount / 10 ** currencyDigits(currency));

export const CURRENCIES = ["usd", "cny", "cad", "eur", "gbp", "hkd", "sgd", "aud", "jpy"] as const;

// --- Public sales pages (no sign-in) -------------------------------------------------------------

/** One way to buy a course (CoursePurchaseOption): the one-time price (`planId` null) or a monthly / yearly plan. */
export type CoursePurchaseOption = { planId: string | null; interval: PlanInterval; amount: number; currency: string; priceDisplay: string };
export type PublicCourseOffer = { priceDisplay: string; amount: number; currency: string; purchasable: boolean; options: CoursePurchaseOption[] };
export type PublicCourseCard = {
  id: string;
  slug: string;
  name: string;
  emoji: string | null;
  subtitle: string | null;
  description: string | null;
  coverUrl: string | null;
  access: "open" | "private" | "level" | "time" | "paid";
  lessonCount: number;
  totalDurationSeconds: number;
  offer: PublicCourseOffer | null;
};
export type PublicCourseDetail = PublicCourseCard & {
  previewVideoUrl: string | null;
  outcomes: string[];
  instructorBio: string | null;
  faq: { question: string; answer: string }[];
  community: { slug: string; name: string };
  sections: { title: string; lessons: { title: string; durationSeconds: number | null; isPreview: boolean; hasVideo: boolean }[] }[];
};
export type PublicOrderStatus = {
  status: OrderStatus;
  mode: "payment" | "subscription";
  course: { id: string | null; slug: string | null; name: string };
  group: { id: string | null; slug: string | null; name: string } | null;
  claimable: boolean;
};

/** An API error from a public route, its message already in the page's language (`reason` keeps the API's stable code). */
export class PublicApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
    readonly reason?: string,
  ) {
    super(message);
  }
}

async function publicFetch<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: "same-origin", ...init, headers: { "content-type": "application/json", "x-terminus-locale": currentLocale(), ...init?.headers } });
  } catch (error) {
    throw new PublicApiError(0, undefined, errorMessage(error));
  }
  const body = (await res.json().catch(() => null)) as (T & { code?: string; message?: string; data?: { reason?: string } }) | null;
  if (!res.ok) throw new PublicApiError(res.status, body?.code, errorMessage(body), body?.data?.reason);
  return body as T;
}

export const publicApi = {
  courses: () => publicFetch<{ items: PublicCourseCard[] }>("/api/public/courses"),
  course: (slug: string) => publicFetch<PublicCourseDetail>(`/api/public/courses/${encodeURIComponent(slug)}`),
  /** A course (slug or id; `planId` for a subscription plan) or a group on a public sales page (groupSlug or id, with its plan). */
  guestCheckout: (input: { slug?: string; courseId?: string; groupSlug?: string; accessGroupId?: string; planId?: string; email?: string }) =>
    publicFetch<{ url: string; orderId: string }>("/api/public/commerce-stripe/checkout", { method: "POST", body: JSON.stringify({ ...input, locale: currentLocale() }) }),
  /** Groups whose public sales page is on. */
  groups: () => publicFetch<{ items: PublicGroup[] }>("/api/public/commerce-stripe/groups"),
  group: (slug: string) => publicFetch<PublicGroup>(`/api/public/commerce-stripe/groups/${encodeURIComponent(slug)}`),
  order: (sessionId: string) => publicFetch<PublicOrderStatus>(`/api/public/commerce-stripe/orders/${encodeURIComponent(sessionId)}`),
  claim: (sessionId: string, claim: string) =>
    publicFetch<{ token: string; courseId: string | null; accessGroupId: string | null }>(`/api/public/commerce-stripe/orders/${encodeURIComponent(sessionId)}/claim`, { method: "POST", body: JSON.stringify({ claim }) }),
  /** Better Auth's one-time-token plugin: sets the session cookie. */
  verifyOneTimeToken: (token: string) => publicFetch<unknown>("/api/auth/one-time-token/verify", { method: "POST", body: JSON.stringify({ token }) }),
};

export const publicKeys = {
  courses: ["public", "courses"] as const,
  course: (slug: string) => ["public", "course", slug] as const,
  groups: ["public", "groups"] as const,
  group: (slug: string) => ["public", "group", slug] as const,
};

// --- Member buying (in-app) ----------------------------------------------------------------------

/** Member checkout as a mutation: redirects to Stripe, or refreshes every query when the member already owns the course. */
export function useBuyCourse() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: string | { courseId: string; planId?: string | null }) =>
      typeof input === "string" ? startMemberCheckout(input) : startMemberCheckout(input.courseId, input.planId),
    onSuccess: (r) => {
      if (r.alreadyOwned || !r.url) queryClient.invalidateQueries();
    },
  });
}

/** The lesson error says the course is paid and not owned (`COURSE_LOCK_PAID`); returns its course id, or null. */
export function paidLockCourseId(error: unknown): string | null | undefined {
  const data = (error as { data?: { reason?: string; params?: { courseId?: string } } } | null)?.data;
  if (data?.reason !== "COURSE_LOCK_PAID") return undefined;
  return data.params?.courseId ?? null;
}
