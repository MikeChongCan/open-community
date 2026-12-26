import { readSecret } from "@terminus/db";
import { log } from "./observability";

/**
 * Cloudflare Turnstile on the public forms that make the site email an address somebody typed (or try a password), so
 * bots cannot use them to mail strangers. Off unless the deployment sets both keys.
 */
export type Turnstile = {
  siteKey: string;
  /** Whether the token is a fresh one from this site's widget. An unreachable Cloudflare counts as no. */
  verify: (token: string | null | undefined, ip?: string | null) => Promise<boolean>;
};

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
/** Where the web app puts the token; plain HTML forms post the widget's own `TURNSTILE_FIELD`. */
export const CAPTCHA_HEADER = "x-captcha-response";
export const TURNSTILE_FIELD = "cf-turnstile-response";
export const CAPTCHA_FAILED = { code: "CAPTCHA_FAILED", message: "Could not verify that you are human", reason: "captcha_failed" };

export function turnstileVerifier({ siteKey, secretKey, fetch: send = fetch }: { siteKey: string; secretKey: string; fetch?: (url: string, init: RequestInit) => Promise<Response> }): Turnstile {
  return {
    siteKey,
    verify: async (token, ip) => {
      if (!token || token.length > 2048) return false;
      try {
        const res = await send(SITEVERIFY, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ secret: secretKey, response: token, ...(ip ? { remoteip: ip } : {}) }),
          signal: AbortSignal.timeout(10_000),
        });
        const answer = (await res.json()) as { success?: boolean; "error-codes"?: string[] };
        if (answer.success !== true) log.info("turnstile refused", { errors: (answer["error-codes"] ?? []).join(",") });
        return answer.success === true;
      } catch (error) {
        log.error("turnstile unreachable", { error: String(error) });
        return false;
      }
    },
  };
}

/** From `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` (or `TURNSTILE_SECRET_KEY_FILE`); one without the other is a mistake. */
export function turnstileFromEnv(): Turnstile | undefined {
  const siteKey = process.env.TURNSTILE_SITE_KEY?.trim();
  const secretKey = readSecret("TURNSTILE_SECRET_KEY");
  if (!siteKey && !secretKey) return undefined;
  if (!siteKey || !secretKey) throw new Error("Set both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY, or neither");
  return turnstileVerifier({ siteKey, secretKey });
}

/** POSTs that need a token in `CAPTCHA_HEADER`. The waitlist checks its own: its landing page form cannot send a header. */
const PROTECTED = [
  /^\/api\/auth\/(?:sign-up\/email|sign-in\/email|sign-in\/magic-link|email-otp\/send-verification-otp|email-otp\/request-password-reset|forget-password\/email-otp|request-password-reset|send-verification-email)$/,
  /^\/api\/public\/newsletter\/subscribe$/,
  /^\/api\/public\/events\/[^/]+\/rsvp$/,
];
/** Extra and trailing slashes reach the same handlers, so they are no way around the check. */
export const needsCaptcha = (method: string, path: string) => {
  const normalized = path.replace(/\/{2,}/g, "/").replace(/(.)\/$/, "$1");
  return method === "POST" && PROTECTED.some((re) => re.test(normalized));
};
