import { oc } from "@orpc/contract";
import { z } from "zod";

/**
 * The site waitlist: while `site.launchMode` is `waitlist`, new accounts need a waitlist invitation (an invite link bound
 * to the person's email); visitors join the list from the landing page or the sign-in page and confirm by email.
 */

export const LAUNCH_MODES = ["open", "waitlist"] as const;
export const LaunchMode = z.enum(LAUNCH_MODES);
export type LaunchMode = z.infer<typeof LaunchMode>;

export const WAITLIST_STATUSES = ["pending", "confirmed", "invited", "joined", "removed"] as const;
export const WaitlistStatus = z.enum(WAITLIST_STATUSES);
export type WaitlistStatus = z.infer<typeof WaitlistStatus>;

/** Places one confirmed referral moves a person up the list. */
export const WAITLIST_REFERRAL_BOOST = 5;

/** How someone heard about the community, grouped for the question page. `other` needs a short note. */
export const WAITLIST_FOUND_VIA = [
  { group: "social", values: ["xiaohongshu", "wechat", "douyin", "bilibili", "zhihu", "weibo", "youtube", "x", "linkedin", "instagram", "tiktok", "reddit"] },
  { group: "ai", values: ["chatgpt", "claude", "gemini", "perplexity", "deepseek", "doubao", "kimi"] },
  { group: "search", values: ["google", "baidu"] },
  { group: "other", values: ["friend", "other"] },
] as const;
export const WAITLIST_FOUND_VIA_VALUES = WAITLIST_FOUND_VIA.flatMap((g) => [...g.values]);
export type WaitlistFoundVia = (typeof WAITLIST_FOUND_VIA_VALUES)[number];

/** What is kept about the request someone signed up with, in CSV order. */
export const WAITLIST_CLIENT_FIELDS = [
  "ip", "country", "region", "regionCode", "city", "postalCode", "continent", "latitude", "longitude", "metroCode", "ipTimezone",
  "timezone", "userAgent", "acceptLanguage", "referer", "cfRay",
] as const;

export const WaitlistEntry = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  locale: z.string(),
  status: WaitlistStatus,
  position: z.number().int().nullable().describe("Place in line among confirmed entries (null unless confirmed)"),
  referralCode: z.string(),
  referrals: z.number().int().describe("Confirmed people who joined through this entry's share link"),
  referredBy: z.object({ id: z.string(), email: z.string() }).nullable(),
  newsletter: z.boolean(),
  source: z.record(z.string(), z.string()),
  client: z
    .partialRecord(z.enum(WAITLIST_CLIENT_FIELDS), z.string())
    .nullable()
    .describe("The browser the person signed up with, as it described itself, and where Cloudflare places its IP address; null for entries from before this was recorded"),
  foundVia: z.string().nullable(),
  foundViaOther: z.string().nullable(),
  goal: z.string().nullable(),
  createdAt: z.date(),
  confirmedAt: z.date().nullable(),
  invitedAt: z.date().nullable(),
  joinedAt: z.date().nullable(),
});

export const WaitlistStats = z.object({
  launchMode: LaunchMode,
  total: z.number().int().describe("Everyone not removed"),
  pending: z.number().int(),
  confirmed: z.number().int().describe("Confirmed and waiting"),
  invited: z.number().int(),
  joined: z.number().int(),
  conversion: z.number().describe("Joined / invited (0–1); 0 before anyone is invited"),
  topReferrers: z.array(z.object({ id: z.string(), email: z.string(), referrals: z.number().int() })),
});

const admin = { tags: ["admin"] as string[] };
const Ids = z.array(z.string().uuid()).min(1).max(500);

export const waitlistContract = {
  stats: oc
    .route({ method: "GET", path: "/waitlist/stats", summary: "Waitlist totals by status, conversion (joined / invited), the top referrers and the launch mode (admins)", ...admin })
    .output(WaitlistStats),
  list: oc
    .route({ method: "GET", path: "/waitlist", summary: `Waitlist entries: filter by status, search email or name, order by position (signup time, each confirmed referral moves a person up ${WAITLIST_REFERRAL_BOOST} places) or by date (admins)`, ...admin })
    .input(
      z.object({
        status: WaitlistStatus.optional(),
        q: z.string().max(200).optional(),
        order: z.enum(["position", "date"]).optional().describe("position: confirmed entries in line first; date: newest first (default)"),
        limit: z.coerce.number().int().min(1).max(200).optional(),
        offset: z.coerce.number().int().min(0).optional(),
      }),
    )
    .output(z.object({ items: z.array(WaitlistEntry), total: z.number().int() })),
  exportCsv: oc
    .route({ method: "GET", path: "/waitlist/export", summary: "Every waitlist entry (or one status) as CSV: email, name, status, position, referrals, language, source, browser, how they heard about us, their goal and dates (admins)", ...admin })
    .input(z.object({ status: WaitlistStatus.optional() }))
    .output(z.object({ csv: z.string() })),
  invite: oc
    .route({
      method: "POST",
      path: "/waitlist/invite",
      summary: "Invite confirmed waitlist entries, by id or the top N in line: each gets a single-use invite link bound to their email and an invitation email in their language (admins)",
      ...admin,
    })
    .input(z.union([z.object({ ids: Ids }), z.object({ topN: z.number().int().min(1).max(500) })]))
    .output(z.object({ invited: z.number().int(), skipped: z.number().int().describe("Not confirmed (pending, already invited, joined or removed)") })),
  remove: oc
    .route({ method: "POST", path: "/waitlist/remove", summary: "Take entries off the waitlist; an unused invitation of theirs stops working (admins)", ...admin })
    .input(z.object({ ids: Ids }))
    .output(z.object({ removed: z.number().int() })),
  resendConfirmation: oc
    .route({ method: "POST", path: "/waitlist/{id}/resend", summary: "Send a pending entry a new confirmation email (the old link stops working) (admins)", ...admin })
    .input(z.object({ id: z.string().uuid() }))
    .output(z.object({ ok: z.literal(true) })),
  setLaunchMode: oc
    .route({
      method: "POST",
      path: "/waitlist/launch-mode",
      summary: "Switch the site between waitlist (new accounts need a waitlist invitation) and open. When opening, notifyRemaining emails every confirmed or invited entry who has not joined that the site is open (instance admins)",
      ...admin,
    })
    .input(z.object({ mode: LaunchMode, notifyRemaining: z.boolean().optional() }))
    .output(z.object({ mode: LaunchMode, notified: z.number().int() })),
};
