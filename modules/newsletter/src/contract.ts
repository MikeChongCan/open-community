import { oc } from "@orpc/contract";
import { z } from "zod";

export const SUBSCRIBER_STATUSES = ["pending", "confirmed", "unsubscribed"] as const;
export const SUBSCRIBER_SOURCES = ["form", "member", "purchase", "import", "admin", "waitlist"] as const;
export const BROADCAST_STATUSES = ["draft", "scheduled", "sending", "sent", "canceled"] as const;
export const RECIPIENT_STATUSES = ["queued", "sending", "sent", "failed", "bounced", "complained", "skipped"] as const;

export const SubscriberStatus = z.enum(SUBSCRIBER_STATUSES);
export const SubscriberSource = z.enum(SUBSCRIBER_SOURCES);

const PurchaseSubject = { subjectType: z.enum(["course", "group"]), subjectId: z.uuid() };

/** Who a broadcast goes to. Every audience is confirmed subscribers only, minus suppressed addresses. */
export const Audience = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }),
  z.object({ kind: z.literal("members") }),
  z.object({ kind: z.literal("buyers"), ...PurchaseSubject }),
  z.object({ kind: z.literal("not_buyers"), ...PurchaseSubject }),
]);
export type Audience = z.infer<typeof Audience>;

export const Subscriber = z.object({
  id: z.uuid(),
  email: z.string(),
  status: SubscriberStatus,
  source: SubscriberSource,
  actorId: z.uuid().nullable(),
  createdAt: z.date(),
  confirmedAt: z.date().nullable(),
  unsubscribedAt: z.date().nullable(),
});

export const SubscriberCounts = z.object({ confirmed: z.number(), pending: z.number(), unsubscribed: z.number(), total: z.number() });

export const BroadcastStats = z.object({
  recipients: z.number(),
  queued: z.number(),
  sent: z.number(),
  failed: z.number(),
  bounced: z.number(),
  complained: z.number(),
  skipped: z.number(),
});

export const Broadcast = z.object({
  id: z.uuid(),
  subject: z.string(),
  /** Markdown. Raw HTML is shown as text; links must be http(s) or mailto. */
  body: z.string(),
  audience: Audience,
  status: z.enum(BROADCAST_STATUSES),
  scheduledAt: z.date().nullable(),
  startedAt: z.date().nullable(),
  finishedAt: z.date().nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
  stats: BroadcastStats,
});

const Subject = z.string().trim().min(1).max(200);
const Body = z.string().trim().min(1).max(100_000);
const Id = z.object({ id: z.uuid() });

export const Settings = z.object({
  /** CAN-SPAM: shown in every broadcast's footer. Broadcasts cannot be sent until it is set. */
  postalAddress: z.string(),
  /** Broadcast emails per minute, across this community's broadcasts. */
  sendRatePerMinute: z.number().int(),
});

const admin = { tags: ["admin"] };

export const newsletterContract = {
  status: oc
    .route({ method: "GET", path: "/newsletter/subscription", summary: "Whether I receive the community newsletter" })
    .output(z.object({ subscribed: z.boolean() })),
  subscribe: oc
    .route({ method: "PUT", path: "/newsletter/subscription", summary: "Subscribe to the community newsletter" })
    .output(z.object({ subscribed: z.literal(true) })),
  unsubscribe: oc
    .route({ method: "DELETE", path: "/newsletter/subscription", summary: "Unsubscribe from the community newsletter" })
    .output(z.object({ subscribed: z.literal(false) })),

  subscriberCounts: oc
    .route({ method: "GET", path: "/newsletter/subscribers/counts", summary: "How many people are on the newsletter list, by status (admins)", ...admin })
    .output(SubscriberCounts),
  listSubscribers: oc
    .route({ method: "GET", path: "/newsletter/subscribers", summary: "Newsletter subscribers, newest first, searchable by email (admins)", ...admin })
    .input(
      z.object({
        q: z.string().trim().max(200).optional(),
        status: SubscriberStatus.optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
    )
    .output(z.object({ items: z.array(Subscriber), total: z.number() })),
  exportSubscribers: oc
    .route({ method: "GET", path: "/newsletter/subscribers/export", summary: "All newsletter subscribers as CSV (admins)", ...admin })
    .input(z.object({ status: SubscriberStatus.optional() }))
    .output(z.object({ csv: z.string() })),
  importSubscribers: oc
    .route({
      method: "POST",
      path: "/newsletter/subscribers/import",
      summary: "Import confirmed subscribers from CSV (an email column, or one address per line); the admin attests that every address gave consent (admins)",
      ...admin,
    })
    .input(z.object({ csv: z.string().max(5_000_000), consentAttested: z.literal(true) }))
    .output(z.object({ added: z.number(), alreadySubscribed: z.number(), skipped: z.number(), invalid: z.number() })),
  addSubscriber: oc
    .route({ method: "POST", path: "/newsletter/subscribers", summary: "Add one confirmed subscriber; the admin attests the address gave consent (admins)", ...admin })
    .input(z.object({ email: z.email().max(320), consentAttested: z.literal(true) }))
    .output(z.object({ subscriber: Subscriber.nullable(), result: z.enum(["added", "already_subscribed", "skipped"]) })),
  removeSubscriber: oc
    .route({ method: "DELETE", path: "/newsletter/subscribers/{id}", summary: "Unsubscribe a subscriber, keeping the row as the opt-out record (admins)", ...admin })
    .input(Id)
    .output(z.object({ ok: z.literal(true) })),
  eraseSubscriber: oc
    .route({
      method: "POST",
      path: "/newsletter/subscribers/{id}/erase",
      summary: "Erase a subscriber and its delivery history; only a one-way fingerprint is kept so automatic additions skip the address (admins)",
      ...admin,
    })
    .input(Id)
    .output(z.object({ ok: z.literal(true) })),

  getSettings: oc
    .route({ method: "GET", path: "/newsletter/settings", summary: "Newsletter settings: footer postal address, send rate (admins)", ...admin })
    .output(Settings),
  updateSettings: oc
    .route({ method: "PUT", path: "/newsletter/settings", summary: "Change the newsletter settings (admins)", ...admin })
    .input(z.object({ postalAddress: z.string().trim().max(500).optional(), sendRatePerMinute: z.number().int().min(1).max(10_000).optional() }))
    .output(Settings),
  audienceOptions: oc
    .route({ method: "GET", path: "/newsletter/audiences", summary: "Courses and access groups a broadcast audience can name (admins)", ...admin })
    .output(z.object({ courses: z.array(z.object({ id: z.uuid(), name: z.string() })), groups: z.array(z.object({ id: z.uuid(), name: z.string() })) })),

  listBroadcasts: oc
    .route({ method: "GET", path: "/newsletter/broadcasts", summary: "Newsletter broadcasts with delivery counts, newest first (admins)", ...admin })
    .output(z.object({ items: z.array(Broadcast) })),
  getBroadcast: oc
    .route({ method: "GET", path: "/newsletter/broadcasts/{id}", summary: "One broadcast with its delivery counts (admins)", ...admin })
    .input(Id)
    .output(Broadcast),
  createBroadcast: oc
    .route({ method: "POST", path: "/newsletter/broadcasts", summary: "Draft a newsletter broadcast (admins)", ...admin })
    .input(z.object({ subject: Subject, body: Body, audience: Audience.default({ kind: "all" }) }))
    .output(Broadcast),
  updateBroadcast: oc
    .route({ method: "PATCH", path: "/newsletter/broadcasts/{id}", summary: "Edit a draft or scheduled broadcast (admins)", ...admin })
    .input(z.object({ id: z.uuid(), subject: Subject.optional(), body: Body.optional(), audience: Audience.optional() }))
    .output(Broadcast),
  deleteBroadcast: oc
    .route({ method: "DELETE", path: "/newsletter/broadcasts/{id}", summary: "Delete a draft or scheduled broadcast (admins)", ...admin })
    .input(Id)
    .output(z.object({ ok: z.literal(true) })),
  previewBroadcast: oc
    .route({ method: "GET", path: "/newsletter/broadcasts/{id}/preview", summary: "The broadcast email as recipients see it, and how many it would reach now (admins)", ...admin })
    .input(Id)
    .output(z.object({ subject: z.string(), html: z.string(), text: z.string(), audienceSize: z.number() })),
  testBroadcast: oc
    .route({ method: "POST", path: "/newsletter/broadcasts/{id}/test", summary: "Send the broadcast to my own address only (admins)", ...admin })
    .input(Id)
    .output(z.object({ sentTo: z.string() })),
  sendBroadcast: oc
    .route({ method: "POST", path: "/newsletter/broadcasts/{id}/send", summary: "Send a broadcast now, or schedule it for later (admins)", ...admin })
    .input(z.object({ id: z.uuid(), scheduledAt: z.iso.datetime({ offset: true }).pipe(z.coerce.date()).optional() }))
    .output(Broadcast),
  cancelBroadcast: oc
    .route({ method: "POST", path: "/newsletter/broadcasts/{id}/cancel", summary: "Unschedule a broadcast, or stop one that is sending (admins)", ...admin })
    .input(Id)
    .output(Broadcast),
};
