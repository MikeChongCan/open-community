import { createHmac, createPublicKey, timingSafeEqual, verify as verifySignature, X509Certificate, type KeyObject } from "node:crypto";
import type { Db } from "@terminus/db";
import { suppressEmail, type SuppressionReason } from "./email";
import { settingsFor, type SettingsStore } from "./settings";

/**
 * Bounce and complaint webhooks (issue #42): Amazon SES events delivered by SNS, and Resend's (Svix-signed) webhooks.
 * A permanent bounce or a complaint adds the address to `email_suppressions`; the mailer skips it from then on.
 * Mounted by the API at `POST /api/webhooks/email/ses` and `POST /api/webhooks/email/resend`.
 */

const json = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// --- Amazon SNS (SES events) ---------------------------------------------------------------------

/** SNS signing certificates and subscribe links are only ever on https://sns.<region>.amazonaws.com(.cn). */
const SNS_HOST = /^sns\.[a-z]{2}(-[a-z]+)+-\d{1,2}\.amazonaws\.com(\.cn)?$/;

const snsUrl = (value: unknown, pem: boolean): URL | null => {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password || !SNS_HOST.test(url.hostname)) return null;
  if (pem && !url.pathname.endsWith(".pem")) return null;
  return url;
};

/** Whether a URL may serve an SNS signing certificate (exported for tests). */
export const isSnsCertUrl = (value: string) => snsUrl(value, true) !== null;

type SnsMessage = {
  Type?: string;
  MessageId?: string;
  Token?: string;
  TopicArn?: string;
  Subject?: string;
  Message?: string;
  Timestamp?: string;
  SignatureVersion?: string;
  Signature?: string;
  SigningCertURL?: string;
  SubscribeURL?: string;
};

/** The string SNS signs (https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html). */
export function snsCanonicalString(m: SnsMessage): string | null {
  const keys =
    m.Type === "Notification"
      ? ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"]
      : m.Type === "SubscriptionConfirmation" || m.Type === "UnsubscribeConfirmation"
        ? ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"]
        : null;
  if (!keys) return null;
  let out = "";
  for (const key of keys) {
    const value = m[key as keyof SnsMessage];
    if (value === undefined || value === null) {
      if (key === "Subject") continue;
      return null;
    }
    out += `${key}\n${value}\n`;
  }
  return out;
}

const certCache = new Map<string, Promise<KeyObject>>();

const keyFromPem = (pem: string) => (pem.includes("BEGIN CERTIFICATE") ? new X509Certificate(pem).publicKey : createPublicKey(pem));

async function downloadCert(url: string, doFetch: typeof fetch) {
  const res = await doFetch(url, { signal: AbortSignal.timeout(10_000), redirect: "error" });
  if (!res.ok) throw new Error(`SNS certificate: HTTP ${res.status}`);
  return res.text();
}

/** Verifies an SNS message signature (SignatureVersion 1: SHA1withRSA, 2: SHA256withRSA). */
export async function verifySnsMessage(m: SnsMessage, opts: { fetch?: typeof fetch; fetchCert?: (url: string) => Promise<string> } = {}): Promise<boolean> {
  const canonical = snsCanonicalString(m);
  if (!canonical || !m.Signature || (m.SignatureVersion !== "1" && m.SignatureVersion !== "2")) return false;
  const certUrl = snsUrl(m.SigningCertURL, true);
  if (!certUrl) return false;
  // Keyed by origin and path, so query strings cannot make us fetch (and cache) the same certificate again.
  const href = `${certUrl.origin}${certUrl.pathname}`;
  if (!certCache.has(href) && certCache.size > 50) certCache.clear();
  let key = certCache.get(href);
  if (!key) {
    const fetchCert = opts.fetchCert ?? ((u: string) => downloadCert(u, opts.fetch ?? fetch));
    key = fetchCert(href).then(keyFromPem);
    certCache.set(href, key);
    key.catch(() => certCache.delete(href));
  }
  try {
    return verifySignature(m.SignatureVersion === "1" ? "RSA-SHA1" : "RSA-SHA256", Buffer.from(canonical), await key, Buffer.from(m.Signature, "base64"));
  } catch {
    return false;
  }
}

type SesEvent = {
  notificationType?: string;
  eventType?: string;
  bounce?: { bounceType?: string; bounceSubType?: string; bouncedRecipients?: { emailAddress?: string; diagnosticCode?: string }[] };
  complaint?: { complaintFeedbackType?: string; complainedRecipients?: { emailAddress?: string }[] };
};

/** Addresses to suppress for one SES event (identity notifications use `notificationType`, configuration-set events `eventType`). */
export function sesEventSuppressions(event: SesEvent): { email: string; reason: SuppressionReason; detail: string | null }[] {
  const type = event.eventType ?? event.notificationType;
  if (type === "Bounce") {
    // Transient bounces (mailbox full, out of office) are retried by SES and do not mark the address.
    if (event.bounce?.bounceType !== "Permanent") return [];
    return (event.bounce.bouncedRecipients ?? [])
      .filter((r) => typeof r.emailAddress === "string")
      .map((r) => ({ email: r.emailAddress!, reason: "bounce" as const, detail: [event.bounce?.bounceSubType, r.diagnosticCode].filter(Boolean).join(": ") || null }));
  }
  if (type === "Complaint") {
    return (event.complaint?.complainedRecipients ?? [])
      .filter((r) => typeof r.emailAddress === "string")
      .map((r) => ({ email: r.emailAddress!, reason: "complaint" as const, detail: event.complaint?.complaintFeedbackType ?? null }));
  }
  return [];
}

/**
 * Amazon SNS HTTPS endpoint for SES bounce and complaint events: verifies the message signature (certificate only from
 * sns.<region>.amazonaws.com), accepts only `email.snsTopicArn` when it is set, confirms subscriptions, and suppresses
 * permanently bounced and complaining addresses. 200 ok, 400 bad payload, 401 bad signature, 403 another topic or a
 * stale message, 503 when `email.snsTopicArn` is not configured (any AWS account could otherwise publish fake bounces).
 */
export async function handleSesWebhook(
  db: Db,
  request: Request,
  opts: { store?: SettingsStore; fetch?: typeof fetch; verify?: boolean; fetchCert?: (url: string) => Promise<string> } = {},
): Promise<Response> {
  let m: SnsMessage;
  try {
    m = JSON.parse(await request.text());
  } catch {
    return json(400, { error: "invalid JSON" });
  }
  if (!m || typeof m !== "object" || typeof m.Type !== "string") return json(400, { error: "not an SNS message" });
  if (opts.verify !== false && !(await verifySnsMessage(m, opts))) return json(401, { error: "invalid SNS signature" });
  const topic = await (opts.store ?? settingsFor(db)).get("email.snsTopicArn");
  if (!topic) return json(503, { error: "set email.snsTopicArn (SES_SNS_TOPIC_ARN) to accept SNS notifications" });
  if (m.TopicArn !== topic) return json(403, { error: "unexpected SNS topic" });
  const sent = Date.parse(m.Timestamp ?? "");
  if (!Number.isFinite(sent) || Math.abs(Date.now() - sent) > 60 * 60_000) return json(403, { error: "stale SNS message" });
  const doFetch = opts.fetch ?? fetch;

  if (m.Type === "SubscriptionConfirmation") {
    const url = snsUrl(m.SubscribeURL, false);
    if (!url) return json(400, { error: "invalid SubscribeURL" });
    const res = await doFetch(url.href, { signal: AbortSignal.timeout(10_000), redirect: "error" }).catch(() => null);
    if (!res?.ok) return json(502, { error: "could not confirm the subscription" });
    console.log(`[email] confirmed SNS subscription to ${m.TopicArn}`);
    return json(200, { ok: true, confirmed: true });
  }
  if (m.Type === "UnsubscribeConfirmation") return json(200, { ok: true });
  if (m.Type !== "Notification") return json(400, { error: `unknown SNS message type ${m.Type}` });

  let event: SesEvent;
  try {
    event = JSON.parse(m.Message ?? "");
  } catch {
    return json(400, { error: "Message is not JSON" });
  }
  if (!event || typeof event !== "object") return json(400, { error: "Message is not an object" });
  let suppressed = 0;
  for (const s of sesEventSuppressions(event)) if (await suppressEmail(db, { ...s, provider: "ses" })) suppressed++;
  return json(200, { ok: true, suppressed });
}

// --- Resend (Svix) -------------------------------------------------------------------------------

const TOLERANCE_S = 5 * 60;

/** Verifies Svix headers: HMAC-SHA256 over `${id}.${timestamp}.${body}` with the base64 key of `whsec_…`. */
export function verifySvixSignature(secret: string, headers: Headers, body: string, now = Date.now()): boolean {
  const id = headers.get("svix-id");
  const timestamp = headers.get("svix-timestamp");
  const signatures = headers.get("svix-signature");
  if (!id || !timestamp || !signatures || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > TOLERANCE_S) return false;
  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  if (!key.length) return false;
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();
  return signatures.split(" ").some((part) => {
    const [version, sig] = part.split(",", 2);
    if (version !== "v1" || !sig) return false;
    const given = Buffer.from(sig, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

type ResendEvent = { type?: string; data?: { to?: string[] | string; bounce?: { type?: string; subType?: string; message?: string } } };

/**
 * Resend webhook endpoint: verifies the Svix signature with `email.resendWebhookSecret` (503 when it is not set),
 * suppresses recipients of `email.bounced` (permanent bounces) and `email.complained`. 200 ok, 400 bad payload,
 * 401 bad signature.
 */
export async function handleResendWebhook(db: Db, request: Request, opts: { store?: SettingsStore; now?: () => number } = {}): Promise<Response> {
  const secret = await (opts.store ?? settingsFor(db)).get("email.resendWebhookSecret");
  if (!secret) return json(503, { error: "the Resend webhook secret is not configured" });
  const body = await request.text();
  if (!verifySvixSignature(secret, request.headers, body, opts.now?.() ?? Date.now())) return json(401, { error: "invalid signature" });
  let event: ResendEvent;
  try {
    event = JSON.parse(body);
  } catch {
    return json(400, { error: "invalid JSON" });
  }
  if (!event || typeof event !== "object" || typeof event.type !== "string") return json(400, { error: "not a Resend event" });
  const reason: SuppressionReason | null = event.type === "email.bounced" ? "bounce" : event.type === "email.complained" ? "complaint" : null;
  if (!reason) return json(200, { ok: true, ignored: event.type });
  const bounce = event.data?.bounce;
  // Resend reports permanent bounces here; skip one it marks otherwise (transient, undetermined).
  if (reason === "bounce" && bounce?.type && !/^(permanent|hard)/i.test(bounce.type)) return json(200, { ok: true, suppressed: 0 });
  const to = event.data?.to;
  const recipients = (Array.isArray(to) ? to : typeof to === "string" ? [to] : []).filter((e): e is string => typeof e === "string");
  const detail = reason === "bounce" ? [bounce?.type, bounce?.subType, bounce?.message].filter(Boolean).join(": ") || null : null;
  let suppressed = 0;
  for (const email of recipients) if (await suppressEmail(db, { email, reason, provider: "resend", detail })) suppressed++;
  return json(200, { ok: true, suppressed });
}
