import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useQuery } from "@tanstack/react-query";
import { client } from "@/lib/api";
import { isModuleMissing } from "@/lib/commerce";
import type { BadgeTone } from "@/components/ui/badge";

/**
 * The mailing list (the optional `newsletter` module). The open-source web app cannot import the module, so the shapes are
 * mirrored here from modules/newsletter/src/contract.ts and the procedures go through the app's oRPC link
 * (`/rpc/newsletter/...`). Without the module those calls answer 404 and the public routes do too (`useNewsletterEnabled`).
 */

export const SUBSCRIBER_STATUSES = ["pending", "confirmed", "unsubscribed"] as const;
export type SubscriberStatus = (typeof SUBSCRIBER_STATUSES)[number];
export type SubscriberSource = "form" | "member" | "purchase" | "import" | "admin" | "waitlist";
export type BroadcastStatus = "draft" | "scheduled" | "sending" | "sent" | "canceled";

type PurchaseSubject = { subjectType: "course" | "group"; subjectId: string };
/** Who a broadcast goes to: always confirmed subscribers only, minus suppressed addresses. */
export type Audience = { kind: "all" } | { kind: "members" } | ({ kind: "buyers" } & PurchaseSubject) | ({ kind: "not_buyers" } & PurchaseSubject);

export type Subscriber = {
  id: string;
  email: string;
  status: SubscriberStatus;
  source: SubscriberSource;
  actorId: string | null;
  createdAt: Date;
  confirmedAt: Date | null;
  unsubscribedAt: Date | null;
};
export type SubscriberCounts = Record<SubscriberStatus | "total", number>;
export type BroadcastStats = { recipients: number; queued: number; sent: number; failed: number; bounced: number; complained: number; skipped: number };
export type Broadcast = {
  id: string;
  subject: string;
  /** Markdown. */
  body: string;
  audience: Audience;
  status: BroadcastStatus;
  scheduledAt: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  stats: BroadcastStats;
};
export type NewsletterSettings = { postalAddress: string; sendRatePerMinute: number };
export type AudienceOptions = { courses: { id: string; name: string }[]; groups: { id: string; name: string }[] };
export type ImportResult = { added: number; alreadySubscribed: number; skipped: number; invalid: number };
export type SubscriberFilter = { q?: string; status?: SubscriberStatus; limit?: number; offset?: number };

export type NewsletterClient = {
  status: () => Promise<{ subscribed: boolean }>;
  subscribe: () => Promise<{ subscribed: true }>;
  unsubscribe: () => Promise<{ subscribed: false }>;
  subscriberCounts: () => Promise<SubscriberCounts>;
  listSubscribers: (input: SubscriberFilter) => Promise<{ items: Subscriber[]; total: number }>;
  exportSubscribers: (input: { status?: SubscriberStatus }) => Promise<{ csv: string }>;
  importSubscribers: (input: { csv: string; consentAttested: true }) => Promise<ImportResult>;
  addSubscriber: (input: { email: string; consentAttested: true }) => Promise<{ subscriber: Subscriber | null; result: "added" | "already_subscribed" | "skipped" }>;
  removeSubscriber: (input: { id: string }) => Promise<{ ok: true }>;
  eraseSubscriber: (input: { id: string }) => Promise<{ ok: true }>;
  getSettings: () => Promise<NewsletterSettings>;
  updateSettings: (input: Partial<NewsletterSettings>) => Promise<NewsletterSettings>;
  audienceOptions: () => Promise<AudienceOptions>;
  listBroadcasts: () => Promise<{ items: Broadcast[] }>;
  getBroadcast: (input: { id: string }) => Promise<Broadcast>;
  createBroadcast: (input: { subject: string; body: string; audience: Audience }) => Promise<Broadcast>;
  updateBroadcast: (input: { id: string; subject?: string; body?: string; audience?: Audience }) => Promise<Broadcast>;
  deleteBroadcast: (input: { id: string }) => Promise<{ ok: true }>;
  previewBroadcast: (input: { id: string }) => Promise<{ subject: string; html: string; text: string; audienceSize: number }>;
  testBroadcast: (input: { id: string }) => Promise<{ sentTo: string }>;
  sendBroadcast: (input: { id: string; scheduledAt?: Date }) => Promise<Broadcast>;
  cancelBroadcast: (input: { id: string }) => Promise<Broadcast>;
};

export const newsletter = (client as unknown as { newsletter: NewsletterClient }).newsletter;

export const newsletterKeys = {
  all: ["newsletter"] as const,
  status: ["newsletter", "status"] as const,
  counts: ["newsletter", "counts"] as const,
  subscribers: (filter: SubscriberFilter) => ["newsletter", "subscribers", filter] as const,
  settings: ["newsletter", "settings"] as const,
  audiences: ["newsletter", "audiences"] as const,
  broadcasts: ["newsletter", "broadcasts"] as const,
  broadcast: (id: string) => ["newsletter", "broadcast", id] as const,
  info: (community: string | undefined) => ["public", "newsletter", community ?? null] as const,
};

/** Whether this deployment has the mailing list, probed with the member's own subscription (404: no module). Undefined while loading. */
export function useNewsletterEnabled(): boolean | undefined {
  const probe = useQuery({ queryKey: newsletterKeys.status, queryFn: () => newsletter.status(), retry: false, staleTime: 5 * 60_000 });
  if (probe.isPending) return undefined;
  return !(probe.isError && isModuleMissing(probe.error));
}

export const SUBSCRIBER_STATUS_LABELS: Record<SubscriberStatus, MessageDescriptor> = {
  pending: msg({ message: "Unconfirmed", context: "subscriber status" }),
  confirmed: msg({ message: "Confirmed", context: "subscriber status" }),
  unsubscribed: msg({ message: "Unsubscribed", context: "subscriber status" }),
};
export const SUBSCRIBER_STATUS_TONES: Record<SubscriberStatus, BadgeTone> = {
  pending: "neutral",
  confirmed: "success",
  unsubscribed: "danger",
};
export const SUBSCRIBER_SOURCE_LABELS: Record<SubscriberSource, MessageDescriptor> = {
  form: msg({ message: "Signup form", context: "subscriber source" }),
  member: msg({ message: "Joined the community", context: "subscriber source" }),
  purchase: msg({ message: "Purchase", context: "subscriber source" }),
  import: msg({ message: "Import", context: "subscriber source" }),
  admin: msg({ message: "Added by an admin", context: "subscriber source" }),
  waitlist: msg({ message: "Waitlist", context: "subscriber source" }),
};
export const BROADCAST_STATUS_LABELS: Record<BroadcastStatus, MessageDescriptor> = {
  draft: msg({ message: "Draft", context: "broadcast status" }),
  scheduled: msg({ message: "Scheduled", context: "broadcast status" }),
  sending: msg({ message: "Sending", context: "broadcast status" }),
  sent: msg({ message: "Sent", context: "broadcast status" }),
  canceled: msg({ message: "Canceled", context: "broadcast status" }),
};
export const BROADCAST_STATUS_TONES: Record<BroadcastStatus, BadgeTone> = {
  draft: "neutral",
  scheduled: "neutral",
  sending: "neutral",
  sent: "success",
  canceled: "neutral",
};

// --- Public pages (no sign-in) -------------------------------------------------------------------

export type NewsletterInfo = { community: { name: string; slug: string; logoUrl: string | null } };
/** Why a public subscribe did not go through: a malformed address, too many tries, or anything else. */
export type SubscribeFailure = "invalid_email" | "rate_limited" | "captcha_failed" | "unavailable";
export type ConfirmResult = { status: "confirmed" | "unsubscribed"; communityName: string } | { status: "invalid" };
/** What a confirmation or unsubscribe link is about: the address is masked (e.g. `a***@example.com`). */
export type LinkPreview = { communityName: string; email: string; status: SubscriberStatus };

const PUBLIC = "/api/public/newsletter";
const json = { "content-type": "application/json" };

export class SubscribeError extends Error {
  constructor(readonly reason: SubscribeFailure) {
    super(reason);
  }
}

async function read<T>(res: Response): Promise<T> {
  if (!res.ok) throw Object.assign(new Error(res.statusText), { status: res.status });
  return (await res.json()) as T;
}

export const publicNewsletter = {
  /** The list's community; rejects (404) when the module is missing or the community is unknown. */
  info: async (community?: string) => read<NewsletterInfo>(await fetch(`${PUBLIC}/info${community ? `?community=${encodeURIComponent(community)}` : ""}`)),
  /** Double opt-in: the same answer whether or not the address is already on the list. `website` is the honeypot. */
  subscribe: async (input: { email: string; community?: string; website: string }, headers: Record<string, string> = {}) => {
    const res = await fetch(`${PUBLIC}/subscribe`, { method: "POST", headers: { ...json, ...headers }, body: JSON.stringify(input) });
    if (res.ok) return;
    throw new SubscribeError(res.status === 400 ? "invalid_email" : res.status === 429 ? "rate_limited" : res.status === 403 ? "captcha_failed" : "unavailable");
  },
  /** Reads what the link confirms without confirming it; null when the link is not valid. */
  confirmPreview: async (token: string): Promise<LinkPreview | null> => {
    const res = await fetch(`${PUBLIC}/confirm/${encodeURIComponent(token)}`);
    if (res.status === 404) return null;
    return read<LinkPreview>(res);
  },
  confirm: async (token: string): Promise<ConfirmResult> => {
    const res = await fetch(`${PUBLIC}/confirm/${encodeURIComponent(token)}`, { method: "POST" });
    if (res.status === 404) return { status: "invalid" };
    if (res.status === 410) return (await res.json()) as ConfirmResult;
    return read<ConfirmResult>(res);
  },
  unsubscribePreview: async (token: string) => read<LinkPreview>(await fetch(`${PUBLIC}/unsubscribe/${encodeURIComponent(token)}`)),
  unsubscribe: async (token: string) => read<{ status: "unsubscribed"; communityName: string }>(await fetch(`${PUBLIC}/unsubscribe/${encodeURIComponent(token)}`, { method: "POST" })),
};

/** The list's public info, or undefined while loading or when this deployment has no mailing list (the form then stays hidden). */
export function useNewsletterInfo(community?: string) {
  return useQuery({ queryKey: newsletterKeys.info(community), queryFn: () => publicNewsletter.info(community), retry: false, staleTime: 5 * 60_000 });
}
