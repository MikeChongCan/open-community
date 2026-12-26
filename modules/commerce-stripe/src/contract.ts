import { oc } from "@orpc/contract";
import { z } from "zod";
import { GROUP_MODES, ORDER_STATUSES, PLAN_INTERVALS } from "./schema";

// Store references only: a pasted Stripe key or signing secret cannot pass this schema.
export const EnvName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
  .max(128)
  .refine((name) => !/^(?:[sr]k_(?:test|live)_|whsec_)/i.test(name), "Provide an environment variable name, never a secret");

/**
 * Variable names a config may set: `STRIPE_…`. The deployment's main community may name any; every other community
 * only names under its own prefix, `STRIPE_<SLUG>_…` (slug uppercased, other characters as `_`), and never uses the
 * settings center's keys.
 */
export const StripeEnvName = EnvName.regex(/^STRIPE_[A-Z0-9_]+$/, "A variable name that starts with STRIPE_ (uppercase letters, digits and _)");

export const Currency = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{3}$/, "A three-letter ISO 4217 currency code");

export const ConfigInput = z.object({
  stripeKeyEnv: StripeEnvName,
  webhookSecretEnv: StripeEnvName,
  /** Stripe Tax on Checkout. */
  automaticTax: z.boolean().default(false),
  /** Require a billing address on Checkout. */
  collectBillingAddress: z.boolean().default(false),
  /** The deployment's currency: new group prices and subscription plans are made in it. Unchanged when left out. */
  currency: Currency.optional(),
  /** Days a past-due subscription keeps access while Stripe retries the card (0: none). Unchanged when left out. */
  pastDueGraceDays: z.number().int().min(0).max(60).optional(),
});

/** The stored config (names saved before the STRIPE_ rule are shown as they are). */
export const Config = z.object({
  stripeKeyEnv: z.string(),
  webhookSecretEnv: z.string(),
  /** Stripe Tax on Checkout. */
  automaticTax: z.boolean().default(false),
  /** Require a billing address on Checkout. */
  collectBillingAddress: z.boolean().default(false),
  currency: z.string().default("usd"),
  pastDueGraceDays: z.number().int().default(7),
});

/** The Stripe events the webhook endpoint must be subscribed to. */
export const WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
  "charge.refunded",
  "charge.dispute.created",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
] as const;

export const OrderStatus = z.enum(ORDER_STATUSES);

/** A course's price as the admin sees it. */
export const CoursePrice = z.object({
  courseId: z.uuid(),
  courseName: z.string(),
  courseSlug: z.string().nullable(),
  /** The course's access rule; it must be `paid` for the price to apply (set it with courses.update). */
  courseAccess: z.string(),
  amount: z.number().int(),
  currency: z.string(),
  priceDisplay: z.string(),
  allowPromotionCodes: z.boolean(),
  active: z.boolean(),
  stripeProductId: z.string().nullable(),
  stripePriceId: z.string(),
  updatedAt: z.date(),
});

export const SetPriceInput = z
  .object({
    courseId: z.uuid(),
    /** Minor units (cents), with `currency`. Saving a new amount creates a new Stripe Price and archives the old one. */
    amount: z.number().int().min(50).max(99_999_999).optional(),
    currency: Currency.default("usd"),
    /** Or adopt an existing one-time Price from the Stripe Dashboard (amount and currency are read from it). */
    priceId: z.string().trim().regex(/^price_[A-Za-z0-9_]+$/).optional(),
    allowPromotionCodes: z.boolean().default(true),
    active: z.boolean().default(true),
  })
  .refine((v) => v.amount !== undefined || v.priceId !== undefined, "Give an amount or an existing priceId");

const Buyer = z.object({ actorId: z.uuid().nullable(), displayName: z.string().nullable(), email: z.string().nullable() });

export const Order = z.object({
  id: z.uuid(),
  createdAt: z.date(),
  paidAt: z.date().nullable(),
  refundedAt: z.date().nullable(),
  status: OrderStatus,
  /** Why it waits for a person (status needs_review): banned, course_missing, group_missing, no_email, amount_mismatch (a session recovered from its metadata that did not pay the course's price), mode_mismatch (paid in the other Stripe mode than the key's), account_deleted (the buyer deleted their account before the payment completed). */
  reviewReason: z.string().nullable(),
  buyer: Buyer,
  /** What was bought: a course (`id` its course id) — or, for group orders, the group's name with a null id (see `group`). */
  course: z.object({ id: z.uuid().nullable(), name: z.string() }),
  /** Set for orders of an access group. */
  group: z.object({ id: z.uuid().nullable(), name: z.string() }).nullable(),
  /** `payment` (one-time) or `subscription` (the first payment of a subscription; renewals are in Stripe). */
  mode: z.enum(["payment", "subscription"]),
  amount: z.number().int(),
  amountRefunded: z.number().int(),
  currency: z.string(),
  priceDisplay: z.string(),
  guest: z.boolean(),
  livemode: z.boolean(),
  checkoutSessionId: z.string(),
  paymentIntentId: z.string().nullable(),
  /** The payment in the Stripe Dashboard (refunds are made there). */
  stripeUrl: z.string().nullable(),
  receiptUrl: z.string().nullable(),
});

export const MyPurchase = z.object({
  orderId: z.uuid(),
  createdAt: z.date(),
  paidAt: z.date().nullable(),
  status: OrderStatus,
  course: z.object({ id: z.uuid().nullable(), name: z.string(), slug: z.string().nullable() }),
  /** Set for one-time purchases of an access group. */
  group: z.object({ id: z.uuid().nullable(), name: z.string(), slug: z.string().nullable() }).nullable(),
  amount: z.number().int(),
  amountRefunded: z.number().int(),
  currency: z.string(),
  priceDisplay: z.string(),
  receiptUrl: z.string().nullable(),
});

const OrderFilter = z.object({ courseId: z.uuid().optional(), status: OrderStatus.optional() });

export const AccountStatus = z.object({
  configured: z.boolean(),
  /** The configured environment variables are set on the server (values are never returned). */
  keyPresent: z.boolean(),
  webhookSecretPresent: z.boolean(),
  /** A restricted key (rk_…), as recommended. */
  restrictedKey: z.boolean(),
  /** Where the secret key comes from: the environment variable the config names (env) or the settings center (settings); null without a key. */
  keySource: z.enum(["env", "settings"]).nullable(),
  /** Test or live keys; null when no key is present. */
  livemode: z.boolean().nullable(),
  connected: z.boolean(),
  account: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  /** Why the account could not be read (no secrets). */
  error: z.string().nullable(),
  /** Paste this in Stripe → Developers → Webhooks. */
  webhookUrl: z.string(),
  webhookEvents: z.array(z.string()),
  lastWebhookAt: z.date().nullable(),
  lastWebhookType: z.string().nullable(),
  automaticTax: z.boolean(),
  collectBillingAddress: z.boolean(),
  currency: z.string(),
  pastDueGraceDays: z.number().int(),
});

export const CheckoutResult = z.object({
  /** Stripe Checkout to send the browser to; null when the viewer already has access. */
  url: z.string().nullable(),
  alreadyOwned: z.boolean(),
  /** The course (or, for a group, its page) in the web app. */
  courseUrl: z.string(),
  orderId: z.uuid().nullable(),
});

// --- Groups and plans -------------------------------------------------------------------------------

export const GroupMode = z.enum(GROUP_MODES);
export const PlanInterval = z.enum(PLAN_INTERVALS);

/** A way to pay for a group or a course: monthly, yearly (subscriptions) or once. */
export const Plan = z.object({
  id: z.uuid(),
  interval: PlanInterval,
  amount: z.number().int(),
  currency: z.string(),
  priceDisplay: z.string(),
});

/** A plan as admins see it (with its Stripe ids; archived plans still grant to their subscribers). */
export const AdminPlan = Plan.extend({
  active: z.boolean(),
  /** An existing Price from the Stripe Dashboard (its subscriptions map here); never archived in Stripe by this module. */
  adopted: z.boolean(),
  stripePriceId: z.string(),
  stripeProductId: z.string().nullable(),
  /** Subscriptions on this plan that grant access now. */
  subscribers: z.number().int(),
});

const SpaceRef = z.object({ id: z.uuid(), name: z.string(), emoji: z.string().nullable(), type: z.string(), visibility: z.enum(["open", "private", "secret"]) });

export const GroupListing = z.object({
  mode: GroupMode,
  slug: z.string(),
  publicSalesPage: z.boolean(),
  subtitle: z.string().nullable(),
  highlights: z.array(z.string()),
  active: z.boolean(),
  allowPromotionCodes: z.boolean(),
});

/** An access group as the admin sells it: the core group, its listing (null: not listed) and plans. */
export const AdminGroup = z.object({
  accessGroupId: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  memberCount: z.number().int(),
  spaces: z.array(SpaceRef),
  /** Spaces of the group anyone in the community can already open (`open` visibility): selling them gates nothing. */
  openSpaceCount: z.number().int(),
  listing: GroupListing.nullable(),
  plans: z.array(AdminPlan),
  /** Subscriptions still charging for this group's plans (active, trialing, past_due). The app never cancels them. */
  chargingSubscriptions: z.number().int(),
});

/** A subscription that keeps billing for a group after its plans stop selling, make it free or delete it. */
export const ChargingSubscription = z.object({
  subscriptionId: z.string(),
  member: Buyer,
  status: z.string(),
  currentPeriodEnd: z.date().nullable(),
  /** Open it in the Stripe Dashboard to cancel it (the app never does). */
  stripeUrl: z.string(),
});

export const Slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/, "Lowercase letters, digits and dashes");

export const SetGroupListingInput = z.object({
  accessGroupId: z.uuid(),
  mode: GroupMode,
  slug: Slug,
  publicSalesPage: z.boolean().default(false),
  subtitle: z.string().trim().max(300).nullable().optional(),
  highlights: z.array(z.string().trim().min(1).max(300)).max(20).default([]),
  active: z.boolean().default(true),
  allowPromotionCodes: z.boolean().default(true),
});

export const SetPlanInput = z
  .object({
    /** The group or the course the plan sells (exactly one). Courses take `month` / `year` plans (their one-time price is `setPrice`). */
    accessGroupId: z.uuid().optional(),
    courseId: z.uuid().optional(),
    interval: PlanInterval,
    /** Minor units, in the deployment's currency (config). The same amount again returns the current plan. */
    amount: z.number().int().min(50).max(99_999_999).optional(),
    /** Or adopt an existing Price from the Stripe Dashboard (recurring for month/year, one-time otherwise): its existing subscriptions then grant this group. */
    priceId: z.string().trim().regex(/^price_[A-Za-z0-9_]+$/).optional(),
  })
  .refine((v) => (v.accessGroupId ? 1 : 0) + (v.courseId ? 1 : 0) === 1, "Give accessGroupId or courseId")
  .refine((v) => v.amount !== undefined || v.priceId !== undefined, "Give an amount or an existing priceId")
  .refine((v) => !(v.courseId && v.interval === "one_time"), "A course's one-time price is set with setPrice");

/** What the viewer has of a group. */
export const GroupAccess = z.object({
  /** The viewer may open the group's spaces through it. */
  member: z.boolean(),
  /** How they got it: self (joined free), purchase (bought), or given (manual, default, invite, import, paywall). Null when not a member. */
  source: z.enum(["self", "purchase", "given"]).nullable(),
  /** The subscription that grants it, when one does. */
  subscription: z.object({ status: z.string(), currentPeriodEnd: z.date().nullable(), cancelAtPeriodEnd: z.boolean(), graceEndsAt: z.date().nullable() }).nullable(),
});

/** A listed group as members (and visitors, on public pages) see it. */
export const PublicGroup = z.object({
  accessGroupId: z.uuid(),
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  subtitle: z.string().nullable(),
  highlights: z.array(z.string()),
  mode: GroupMode,
  /** Active plans (empty for free groups). */
  plans: z.array(Plan),
  /** Stripe is set up for this community (paid modes can be bought). */
  purchasable: z.boolean(),
  /** Its spaces that are not secret. */
  spaces: z.array(SpaceRef.omit({ visibility: true })),
  community: z.object({ slug: z.string(), name: z.string() }),
  publicSalesPage: z.boolean(),
});

export const MemberGroup = PublicGroup.extend({ access: GroupAccess });

export const SubscriptionTarget = z.object({ type: z.enum(["group", "course"]), id: z.uuid(), name: z.string(), slug: z.string().nullable() });

export const MySubscription = z.object({
  subscriptionId: z.string(),
  /** Stripe's status: active, trialing, past_due, canceled, unpaid, incomplete, incomplete_expired, paused. */
  status: z.string(),
  /** Gives access now (past_due within the grace period counts). */
  entitled: z.boolean(),
  targets: z.array(SubscriptionTarget),
  interval: PlanInterval.nullable(),
  priceDisplay: z.string().nullable(),
  /** The current period's end: the renewal date, or the end of access after cancelling. */
  currentPeriodEnd: z.date().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  /** Past due: access ends at this time unless the payment goes through. */
  graceEndsAt: z.date().nullable(),
});

export const AdminSubscription = MySubscription.extend({
  member: Buyer,
  customerId: z.string(),
  livemode: z.boolean(),
  stripeUrl: z.string(),
  syncedAt: z.date(),
});

const Paging = { limit: z.coerce.number().int().min(1).max(500).default(50), offset: z.coerce.number().int().min(0).default(0) };

export const commerceStripeContract = {
  config: oc
    .route({ method: "GET", path: "/commerce-stripe/config", summary: "Stripe selling: environment variable names, Checkout options, currency and past-due grace (admins)" })
    .output(z.object({ config: Config.nullable() })),
  setConfig: oc
    .route({ method: "PUT", path: "/commerce-stripe/config", summary: "Set the Stripe key and webhook secret environment variable NAMES, Checkout options, currency and past-due grace days (admins)" })
    .input(ConfigInput)
    .output(z.object({ config: Config })),
  account: oc
    .route({ method: "GET", path: "/commerce-stripe/account", summary: "Stripe connection: account name, test or live, webhook URL and events, last webhook received (admins)" })
    .output(AccountStatus),
  prices: oc
    .route({ method: "GET", path: "/commerce-stripe/prices", summary: "Course prices (admins)" })
    .output(z.object({ items: z.array(CoursePrice) })),
  setPrice: oc
    .route({ method: "PUT", path: "/commerce-stripe/courses/{courseId}/price", summary: "Price a course: creates or updates its Stripe Product and Price (a new amount archives the old Price), or adopts an existing price_id (admins)" })
    .input(SetPriceInput)
    .output(CoursePrice),
  removePrice: oc
    .route({ method: "DELETE", path: "/commerce-stripe/courses/{courseId}/price", summary: "Stop selling a course (buyers keep it) (admins)" })
    .input(z.object({ courseId: z.uuid() }))
    .output(z.object({ ok: z.literal(true) })),
  groups: oc
    .route({ method: "GET", path: "/commerce-stripe/groups", summary: "Access groups with their sales listing (free, subscription or one-time) and plans (admins)" })
    .output(z.object({ items: z.array(AdminGroup) })),
  groupSubscriptions: oc
    .route({ method: "GET", path: "/commerce-stripe/groups/{accessGroupId}/subscriptions", summary: "The subscriptions still charging for an access group, with Stripe links to cancel them (admins; the app never cancels)" })
    .input(z.object({ accessGroupId: z.uuid() }))
    .output(z.object({ items: z.array(ChargingSubscription), total: z.number().int() })),
  setGroupListing: oc
    .route({ method: "PUT", path: "/commerce-stripe/groups/{accessGroupId}", summary: "List an access group: access mode (free, subscription, one_time), sales page slug and text (admins)" })
    .input(SetGroupListingInput)
    .output(AdminGroup),
  coursePlans: oc
    .route({ method: "GET", path: "/commerce-stripe/courses/{courseId}/plans", summary: "A course's subscription plans (admins)" })
    .input(z.object({ courseId: z.uuid() }))
    .output(z.object({ items: z.array(AdminPlan) })),
  setPlan: oc
    .route({ method: "PUT", path: "/commerce-stripe/plans", summary: "Set a group's or course's monthly, yearly or one-time price: creates the Stripe Product and Price idempotently (a new amount archives the previous plan; its subscribers keep access), or adopts an existing price_id (admins)" })
    .input(SetPlanInput)
    .output(AdminPlan),
  removePlan: oc
    .route({ method: "DELETE", path: "/commerce-stripe/plans/{planId}", summary: "Stop selling a plan (current subscribers keep access until their subscription ends) (admins)" })
    .input(z.object({ planId: z.uuid() }))
    .output(z.object({ ok: z.literal(true) })),
  subscriptions: oc
    .route({ method: "GET", path: "/commerce-stripe/subscriptions", summary: "Subscriptions on this community's plans, with member and access state (admins)" })
    .input(z.object({ status: z.string().max(40).optional(), ...Paging }))
    .output(z.object({ items: z.array(AdminSubscription), total: z.number().int() })),
  importSubscriptions: oc
    .route({ method: "POST", path: "/commerce-stripe/subscriptions/import", summary: "Read every Stripe subscription on this community's plans (adopted price ids included) and grant access to members whose verified email matches (admins)" })
    .output(z.object({ checked: z.number().int(), imported: z.number().int(), unmatched: z.number().int() })),
  catalog: oc
    .route({ method: "GET", path: "/commerce-stripe/catalog", summary: "Groups members can join or buy, with the viewer's access" })
    .output(z.object({ items: z.array(MemberGroup) })),
  group: oc
    .route({ method: "GET", path: "/commerce-stripe/catalog/{slug}", summary: "A listed group by its slug, with the viewer's access" })
    .input(z.object({ slug: z.string().max(80) }))
    .output(MemberGroup),
  spaceOffers: oc
    .route({ method: "GET", path: "/commerce-stripe/spaces/{spaceId}/offers", summary: "Listed groups that open a space, for its lock screen (free to join, or the plans to buy)" })
    .input(z.object({ spaceId: z.uuid() }))
    .output(z.object({ items: z.array(MemberGroup) })),
  joinGroup: oc
    .route({ method: "POST", path: "/commerce-stripe/groups/{accessGroupId}/join", summary: "Join a free group (its spaces open at once)" })
    .input(z.object({ accessGroupId: z.uuid() }))
    .output(MemberGroup),
  leaveGroup: oc
    .route({ method: "POST", path: "/commerce-stripe/groups/{accessGroupId}/leave", summary: "Leave a free group you joined yourself" })
    .input(z.object({ accessGroupId: z.uuid() }))
    .output(MemberGroup),
  checkout: oc
    .route({ method: "POST", path: "/commerce-stripe/checkout", summary: "Buy a paid course or group (web only): a Stripe Checkout URL (one-time or subscription by the plan), or alreadyOwned with the URL to open" })
    .input(
      z
        .object({ courseId: z.uuid().optional(), accessGroupId: z.uuid().optional(), planId: z.uuid().optional() })
        .refine((v) => (v.courseId ? 1 : 0) + (v.accessGroupId ? 1 : 0) === 1, "Give courseId or accessGroupId"),
    )
    .output(CheckoutResult),
  purchases: oc
    .route({ method: "GET", path: "/commerce-stripe/purchases", summary: "My one-time purchases (courses and groups), with Stripe receipt links" })
    .output(z.object({ items: z.array(MyPurchase) })),
  mySubscriptions: oc
    .route({ method: "GET", path: "/commerce-stripe/subscriptions/mine", summary: "My subscriptions: status, renewal or end date, what they give" })
    .output(z.object({ items: z.array(MySubscription), canManageBilling: z.boolean() })),
  billingPortal: oc
    .route({ method: "POST", path: "/commerce-stripe/billing-portal", summary: "Open the Stripe Customer Portal to cancel a subscription or update the card (web only): a short-lived URL", tags: ["web-only"] })
    .input(z.object({ returnPath: z.string().max(200).regex(/^\/[A-Za-z0-9/_\-?=&.]*$/).optional() }))
    .output(z.object({ url: z.string() })),
  orders: oc
    .route({ method: "GET", path: "/commerce-stripe/orders", summary: "Orders, newest first; filter by course or status (admins)" })
    .input(OrderFilter.extend(Paging))
    .output(z.object({ items: z.array(Order), total: z.number().int() })),
  exportOrders: oc
    .route({ method: "GET", path: "/commerce-stripe/orders/export", summary: "Orders as CSV (admins)" })
    .input(OrderFilter)
    .output(z.object({ filename: z.string(), contentType: z.literal("text/csv"), csv: z.string() })),
  retryOrder: oc
    .route({ method: "POST", path: "/commerce-stripe/orders/{orderId}/retry", summary: "Fulfil an order held for review again (e.g. after lifting a ban) (admins)" })
    .input(z.object({ orderId: z.uuid() }))
    .output(Order),
  reconcile: oc
    .route({ method: "POST", path: "/commerce-stripe/reconcile", summary: "Read paid Checkout Sessions of the last N days from Stripe and grant anything a lost webhook missed (admins)" })
    .input(z.object({ days: z.number().int().min(1).max(30).default(3) }))
    .output(z.object({ checked: z.number().int(), fulfilled: z.number().int() })),
};

// --- Public routes (no sign-in), under /api/public/commerce-stripe ------------------------------------
// Not part of the oRPC contract (they run without a session); the shapes are exported for the web app.

/** POST /api/public/commerce-stripe/checkout: a guest checkout (rate-limited per address). */
export const GuestCheckoutInput = z
  .object({
    courseId: z.uuid().optional(),
    slug: z.string().trim().toLowerCase().max(80).optional(),
    /** A group on a public sales page, by id or slug, with the plan to buy. */
    accessGroupId: z.uuid().optional(),
    groupSlug: z.string().trim().toLowerCase().max(80).optional(),
    /** The plan (required for groups; for courses, a subscription plan instead of the one-time price). */
    planId: z.uuid().optional(),
    /** The community's slug; default: the deployment's. */
    community: z.string().max(100).optional(),
    /** Prefills Stripe's email field. */
    email: z.email().max(255).optional(),
    /** The sales page's language: the buyer's emails use it, and a new account keeps it as its language. */
    locale: z.string().max(20).optional(),
  })
  .refine((v) => v.courseId || v.slug || v.accessGroupId || v.groupSlug, "Give a course (courseId or slug) or a group (accessGroupId or groupSlug)");
export const GuestCheckoutResult = z.object({ url: z.string(), orderId: z.uuid() });

/** GET /api/public/commerce-stripe/orders/<checkout session id>: the success page polls this. No personal data. */
export const PublicOrderStatus = z.object({
  status: OrderStatus,
  mode: z.enum(["payment", "subscription"]),
  course: z.object({ id: z.uuid().nullable(), slug: z.string().nullable(), name: z.string() }),
  group: z.object({ id: z.uuid().nullable(), slug: z.string().nullable(), name: z.string() }).nullable(),
  /** The guest may still exchange the `claim` from their success URL for a sign-in (once, within an hour of paying). */
  claimable: z.boolean(),
});

/** POST /api/public/commerce-stripe/orders/<checkout session id>/claim with { claim }: a one-time sign-in token. */
export const ClaimInput = z.object({ claim: z.string().min(20).max(200) });
export const ClaimResult = z.object({
  /** Exchange at Better Auth: POST /api/auth/one-time-token/verify { token } (sets the session cookie), within a minute. */
  token: z.string(),
  courseId: z.uuid().nullable(),
  accessGroupId: z.uuid().nullable(),
});

/** GET /api/public/commerce-stripe/groups and /groups/<slug>: groups whose public sales page is on. */
export const PublicGroupList = z.object({ items: z.array(PublicGroup) });
