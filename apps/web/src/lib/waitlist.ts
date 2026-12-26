import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useQuery } from "@tanstack/react-query";
import { currentLocale, WAITLIST_FOUND_VIA_VALUES, type LaunchMode, type WaitlistFoundVia, type WaitlistStatus } from "@terminus/client";
import type { BadgeTone } from "@/components/ui/badge";

/**
 * The public site's launch mode and the waitlist form's API (`/api/public/site`, `/api/public/waitlist`). While the site is
 * in waitlist mode, new accounts need a waitlist invitation; visitors join the list here and confirm by email.
 */

export type SiteInfo = { launchMode: LaunchMode; newsletterSignup: boolean; turnstileSiteKey: string | null };

/** How the no-JavaScript form (and the API) report a sign-up: `?waitlist=` on the page it redirects back to. */
export const WAITLIST_OUTCOMES = ["sent", "invalid_email", "rate_limited"] as const;
export type WaitlistOutcome = (typeof WAITLIST_OUTCOMES)[number];
export type WaitlistFailure = Exclude<WaitlistOutcome, "sent"> | "captcha_failed" | "unavailable";

/** Where a sign-up came from: UTM parameters and an outside referrer, stored with the entry. */
export type WaitlistSource = Partial<Record<(typeof SOURCE_FIELDS)[number], string>>;
const SOURCE_FIELDS = ["referrer", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;

export type WaitlistJoinInput = { email: string; name?: string; newsletter?: boolean; ref?: string | null; source?: WaitlistSource; website: string };

export class WaitlistJoinError extends Error {
  constructor(readonly reason: WaitlistFailure) {
    super(reason);
  }
}

export const siteKeys = { info: ["public", "site"] as const };

async function fetchSiteInfo(): Promise<SiteInfo> {
  const res = await fetch("/api/public/site");
  if (!res.ok) throw Object.assign(new Error(res.statusText), { status: res.status });
  return (await res.json()) as SiteInfo;
}

/** Query options for the site info, shared by the `_app` route's beforeLoad and the components that read it. */
export const siteInfoQuery = { queryKey: siteKeys.info, queryFn: fetchSiteInfo, staleTime: 60_000 } as const;

/** The launch mode and whether the waitlist form offers the newsletter (undefined while loading or unreachable). */
export function useSiteInfo() {
  return useQuery({ ...siteInfoQuery, retry: false });
}

export const publicWaitlist = {
  /** Double opt-in: the same answer whether or not the address is already on the list. `website` is the honeypot. */
  join: async (input: WaitlistJoinInput, headers: Record<string, string> = {}) => {
    const body = {
      email: input.email,
      ...(input.name ? { name: input.name } : {}),
      locale: currentLocale(),
      ...(input.ref ? { ref: input.ref } : {}),
      newsletter: input.newsletter === true,
      website: input.website,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...input.source,
    };
    let res: Response;
    try {
      res = await fetch("/api/public/waitlist", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    } catch {
      throw new WaitlistJoinError("unavailable");
    }
    if (res.ok) {
      const answer = (await res.json().catch(() => null)) as { next?: unknown } | null;
      const next = typeof answer?.next === "string" ? answer.next : "";
      if (next.startsWith("/api/public/waitlist/welcome/")) window.location.assign(next);
      return;
    }
    const answer = (await res.json().catch(() => null)) as { reason?: string } | null;
    throw new WaitlistJoinError(answer?.reason === "invalid_email" || res.status === 400 ? "invalid_email" : answer?.reason === "rate_limited" || res.status === 429 ? "rate_limited" : answer?.reason === "captcha_failed" ? "captcha_failed" : "unavailable");
  },
};

/** A referral code from `?ref=` in the shape the server accepts (else null). */
export const referralCodeOf = (value: string | null | undefined) => (value && /^[a-z0-9]{4,16}$/i.test(value.trim()) ? value.trim().toLowerCase() : null);

/** `?waitlist=` from the no-JavaScript form's redirect, if it is one of the known outcomes. */
export const waitlistOutcomeOf = (value: string | null | undefined): WaitlistOutcome | null => (WAITLIST_OUTCOMES as readonly string[]).includes(value ?? "") ? (value as WaitlistOutcome) : null;

/** UTM parameters from a page's query string and the referrer when it is another site (same rules as the server's landing page). */
export function waitlistSourceOf(search: string, referrer: string, host: string): WaitlistSource {
  const params = new URLSearchParams(search);
  const source: WaitlistSource = {};
  for (const key of SOURCE_FIELDS.slice(1)) {
    const value = params.get(key)?.trim();
    if (value) source[key] = value.slice(0, 200);
  }
  if (referrer) {
    try {
      const ref = new URL(referrer);
      if (ref.host !== host && (ref.protocol === "https:" || ref.protocol === "http:")) source.referrer = `${ref.origin}${ref.pathname}`.slice(0, 300);
    } catch {
      // Not a URL: left out.
    }
  }
  return source;
}

export const WAITLIST_STATUS_LABELS: Record<WaitlistStatus, MessageDescriptor> = {
  pending: msg({ message: "Waiting for confirmation", context: "waitlist status" }),
  confirmed: msg({ message: "Confirmed", context: "waitlist status" }),
  invited: msg({ message: "Invited", context: "waitlist status" }),
  joined: msg({ message: "Joined", context: "waitlist status" }),
  removed: msg({ message: "Removed", context: "waitlist status" }),
};

export const WAITLIST_STATUS_TONES: Record<WaitlistStatus, BadgeTone> = {
  pending: "warning",
  confirmed: "neutral",
  invited: "neutral",
  joined: "success",
  removed: "neutral",
};

/** Labels for the waitlist "how did you hear about us" answers. */
export const WAITLIST_FOUND_VIA_LABELS: Record<WaitlistFoundVia, MessageDescriptor> = {
  xiaohongshu: msg({ message: "Xiaohongshu", context: "Where someone heard about the community" }),
  wechat: msg({ message: "WeChat", context: "Where someone heard about the community" }),
  douyin: msg({ message: "Douyin", context: "Where someone heard about the community" }),
  bilibili: msg({ message: "Bilibili", context: "Where someone heard about the community" }),
  zhihu: msg({ message: "Zhihu", context: "Where someone heard about the community" }),
  weibo: msg({ message: "Weibo", context: "Where someone heard about the community" }),
  youtube: msg({ message: "YouTube", context: "Where someone heard about the community" }),
  x: msg({ message: "X", context: "The social network, where someone heard about the community" }),
  linkedin: msg({ message: "LinkedIn", context: "Where someone heard about the community" }),
  instagram: msg({ message: "Instagram", context: "Where someone heard about the community" }),
  tiktok: msg({ message: "TikTok", context: "Where someone heard about the community" }),
  reddit: msg({ message: "Reddit", context: "Where someone heard about the community" }),
  chatgpt: msg({ message: "ChatGPT", context: "Where someone heard about the community" }),
  claude: msg({ message: "Claude", context: "Where someone heard about the community" }),
  gemini: msg({ message: "Gemini", context: "Where someone heard about the community" }),
  perplexity: msg({ message: "Perplexity", context: "Where someone heard about the community" }),
  deepseek: msg({ message: "DeepSeek", context: "Where someone heard about the community" }),
  doubao: msg({ message: "Doubao", context: "Where someone heard about the community" }),
  kimi: msg({ message: "Kimi", context: "Where someone heard about the community" }),
  google: msg({ message: "Google", context: "Where someone heard about the community" }),
  baidu: msg({ message: "Baidu", context: "Where someone heard about the community" }),
  friend: msg({ message: "A friend", context: "Where someone heard about the community" }),
  other: msg({ message: "Other", context: "Where someone heard about the community" }),
};

export const foundViaLabelOf = (value: string | null): MessageDescriptor | null => (value && (WAITLIST_FOUND_VIA_VALUES as readonly string[]).includes(value) ? WAITLIST_FOUND_VIA_LABELS[value as WaitlistFoundVia] : null);
