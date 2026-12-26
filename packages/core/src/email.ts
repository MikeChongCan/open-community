import { asc, eq } from "drizzle-orm";
import nodemailer from "nodemailer";
import { pageBrandTokens } from "@terminus/contract/brand";
import { AwsClient } from "aws4fetch";
import { schema, readSecret, type Db } from "@terminus/db";
import { senderWithName, type Brand } from "@terminus/config/brand";
import { deploymentBrand, settingsBrand } from "./brand";
import { DomainError, type Ctx } from "./context";
import { translate } from "@terminus/i18n/server";
import { viewerLanguage, type EmailLanguage } from "./email-language";
import { assertSettingsAdmin, envValue, settingsFor, settingsStoreOf, type SettingsStore } from "./settings";
import { absoluteWebLink } from "./web-links";

/**
 * Email: one message shape for every mail we send (sign-in codes, magic links, invitations, notifications, digests, event guests),
 * a branded HTML + text template, and transports chosen by the email settings (`resend`, `ses`, `smtp`, or `log` for development;
 * environment variables win over the settings center), plus suppression of bounced and complaining addresses.
 */

export type EmailMessage = {
  to: string;
  /** The recipient's language for the template's own words; absent: English. */
  language?: EmailLanguage;
  subject: string;
  /** The plain-text version. A line holding only "—" starts the footer (shown small and grey in HTML). */
  text: string;
  /** Rendered from `text` when absent. */
  html?: string;
  /** Already-rendered HTML for the body (a newsletter broadcast's Markdown); the template still adds header and footer. */
  bodyHtml?: string;
  /** Whose name and brand colour the template uses; absent: the deployment's community. */
  communityId?: string;
  /** A sign-in code: the text line holding only it is shown large in the HTML version. */
  code?: string;
  /** One-click unsubscribe (POST, RFC 8058) for optional mail: becomes the List-Unsubscribe headers. */
  unsubscribeUrl?: string;
  headers?: Record<string, string>;
};

export type SendEmail = (message: EmailMessage) => Promise<void> | void;

/** What actually goes out: the message with its HTML rendered, its sender and headers set. */
export type OutgoingEmail = { from: string; to: string; subject: string; text: string; html: string; headers: Record<string, string> };

export interface EmailTransport {
  readonly name: string;
  /** Resolves with the provider's message id when it gives one (SES, Resend, SMTP). */
  send(message: OutgoingEmail): Promise<void | { messageId?: string }>;
}

// --- Errors --------------------------------------------------------------------------------------

export type EmailErrorCode = "unverified_sender" | "sandbox" | "throttled" | "auth" | "rejected" | "invalid_request" | "unknown";

/** A provider refused the message, classified so admins (and the settings test send) see why. Never carries secrets. */
export class EmailSendError extends Error {
  override readonly name = "EmailSendError";
  constructor(
    readonly provider: string,
    readonly code: EmailErrorCode,
    message: string,
    readonly status: number | null = null,
    readonly retryable = code === "throttled",
  ) {
    super(message);
  }
}

type RetryOpts = { sleep?: (ms: number) => Promise<void>; maxRetries?: number };

/** Retries throttled sends with exponential backoff and jitter (up to 250 ms, 500 ms, 1 s, … capped at 8 s). */
async function withBackoff<T>(attempt: () => Promise<T>, opts: RetryOpts): Promise<T> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const max = opts.maxRetries ?? 3;
  for (let n = 0; ; n++) {
    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof EmailSendError) || error.code !== "throttled" || n >= max) throw error;
      const cap = Math.min(8_000, 250 * 2 ** n);
      await sleep(cap / 2 + Math.random() * (cap / 2));
    }
  }
}

/** Removes any secret a provider might echo back from an error message. */
const redact = (message: string, secrets: (string | undefined)[]) => {
  let out = message;
  for (const s of secrets) if (s && s.length >= 6) out = out.split(s).join("••••");
  return out;
};

/** The bare address of "Name <a@b.c>" or "a@b.c", lowercased. */
export const emailAddressOf = (value: string) => (value.match(/<([^<>\s]+@[^<>\s]+)>/)?.[1] ?? value).trim().toLowerCase();

async function readErrorBody(res: Response): Promise<{ raw: string; json: Record<string, unknown> }> {
  const raw = await res.text().catch(() => "");
  try {
    const json = JSON.parse(raw);
    return { raw, json: json && typeof json === "object" ? json : {} };
  } catch {
    return { raw, json: {} };
  }
}

// --- Transports ----------------------------------------------------------------------------------

/** Development: prints the plain text (so sign-in codes and links can be copied from the log) and the List-Unsubscribe headers. */
export const logTransport: { readonly name: "log"; send(message: OutgoingEmail): Promise<void> } = {
  name: "log",
  async send({ to, subject, text, headers }) {
    const unsubscribe = ["List-Unsubscribe", "List-Unsubscribe-Post"].flatMap((name) => (headers?.[name] ? [`${name}: ${headers[name]}`] : []));
    console.log(`[email] to=${to} subject=${subject}${unsubscribe.length ? `\n${unsubscribe.join("\n")}` : ""}\n${text}`);
  },
};

/** Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email). Throttled sends are retried with backoff. */
export function resendTransport(opts: { apiKey: string; fetch?: typeof fetch } & RetryOpts): EmailTransport {
  const doFetch = opts.fetch ?? fetch;
  return {
    name: "resend",
    async send(m) {
      const body = JSON.stringify({ from: m.from, to: [m.to], subject: m.subject, text: m.text, html: m.html, headers: m.headers });
      return withBackoff(async () => {
        const res = await doFetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { authorization: `Bearer ${opts.apiKey}`, "content-type": "application/json" },
          body,
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) {
          const json = (await res.json().catch(() => ({}))) as { id?: unknown };
          return { messageId: typeof json.id === "string" ? json.id : undefined };
        }
        throw resendError(res.status, await readErrorBody(res), opts.apiKey);
      }, opts);
    },
  };
}

function resendError(status: number, { raw, json }: { raw: string; json: Record<string, unknown> }, apiKey: string) {
  const name = typeof json.name === "string" ? json.name : "";
  const detail = redact(String(json.message ?? raw).slice(0, 300), [apiKey]);
  const message = `Resend: ${status} ${detail}`;
  const err = (code: EmailErrorCode, retryable?: boolean) => new EmailSendError("resend", code, message, status, retryable);
  if (status === 429) return /quota/i.test(name) ? err("rejected", false) : err("throttled");
  if (status === 403 && /domain.*not verified|verify (a|your) domain/i.test(detail)) return err("unverified_sender");
  if (status === 403 && /testing emails to your own/i.test(detail)) return err("sandbox");
  if (status === 401 || status === 403) return err("auth");
  if (status === 400 || status === 422) return err("invalid_request");
  return err("unknown", status >= 500);
}

const SES_REGION = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/;
const SES_AUTH_ERRORS = [
  "InvalidClientTokenId",
  "SignatureDoesNotMatch",
  "AccessDenied",
  "AccessDeniedException",
  "UnrecognizedClientException",
  "ExpiredToken",
  "ExpiredTokenException",
  "IncompleteSignature",
  "MissingAuthenticationToken",
];

/**
 * Amazon SES v2 `SendEmail` over HTTPS, signed with SigV4 (aws4fetch, no AWS SDK). Errors are classified (unverified
 * sender, sandbox recipient, throttling, credentials); throttled sends are retried with backoff.
 */
export function sesTransport(
  opts: { region: string; accessKeyId: string; secretAccessKey: string; sessionToken?: string; configurationSet?: string; fetch?: typeof fetch } & RetryOpts,
): EmailTransport {
  if (!SES_REGION.test(opts.region)) throw new Error(`Invalid SES region "${opts.region}" (e.g. us-east-1)`);
  const doFetch = opts.fetch ?? fetch;
  const aws = new AwsClient({ accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey, sessionToken: opts.sessionToken, service: "ses", region: opts.region, retries: 0 });
  const url = `https://email.${opts.region}.amazonaws.com/v2/email/outbound-emails`;
  return {
    name: "ses",
    async send(m) {
      const body = JSON.stringify({
        FromEmailAddress: m.from,
        Destination: { ToAddresses: [m.to] },
        Content: {
          Simple: {
            Subject: { Data: m.subject, Charset: "UTF-8" },
            Body: { Text: { Data: m.text, Charset: "UTF-8" }, Html: { Data: m.html, Charset: "UTF-8" } },
            ...(Object.keys(m.headers).length ? { Headers: Object.entries(m.headers).map(([Name, Value]) => ({ Name, Value })) } : {}),
          },
        },
        ...(opts.configurationSet ? { ConfigurationSetName: opts.configurationSet } : {}),
      });
      return withBackoff(async () => {
        const signed = await aws.sign(url, { method: "POST", headers: { "content-type": "application/json" }, body });
        const res = await doFetch(signed.url, { method: "POST", headers: signed.headers, body, signal: AbortSignal.timeout(15_000) });
        if (res.ok) {
          const json = (await res.json().catch(() => ({}))) as { MessageId?: unknown };
          return { messageId: typeof json.MessageId === "string" ? json.MessageId : undefined };
        }
        throw sesError(res, await readErrorBody(res), m, [opts.secretAccessKey, opts.sessionToken]);
      }, opts);
    },
  };
}

function sesError(res: Response, { raw, json }: { raw: string; json: Record<string, unknown> }, m: OutgoingEmail, secrets: (string | undefined)[]) {
  const status = res.status;
  // "x-amzn-ErrorType: MessageRejected:http://internal.amazon.com/…", or a body {"__type": "com.amazon…#MessageRejected"}.
  const rawType = res.headers.get("x-amzn-ErrorType") ?? [json.__type, json.Code, json.code].find((v): v is string => typeof v === "string") ?? "";
  const type = rawType.split(":")[0]!.split("#").pop()!.trim();
  const detail = redact(String(json.message ?? json.Message ?? raw).slice(0, 500), secrets);
  const err = (code: EmailErrorCode, what: string, retryable?: boolean) => new EmailSendError("ses", code, `SES: ${what}${type ? ` (${type})` : ""}: ${detail}`, status, retryable);
  if (type === "MailFromDomainNotVerifiedException") return err("unverified_sender", "the MAIL FROM domain is not verified");
  if (type === "MessageRejected" && /not verified/i.test(detail)) {
    // "Email address is not verified. The following identities failed the check in region US-EAST-1: a@b.c, d@e.f"
    const failed = (detail.match(/failed the check in region [^:]+:\s*(.+)$/i)?.[1] ?? "")
      .split(/[,\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const sender = emailAddressOf(m.from);
    const recipient = emailAddressOf(m.to);
    if (failed.includes(sender) || failed.includes(sender.split("@")[1] ?? "")) return err("unverified_sender", "the sender address or its domain is not verified in this region");
    if (failed.includes(recipient) || failed.includes(recipient.split("@")[1] ?? "") || detail.toLowerCase().includes(recipient))
      return err("sandbox", "the account is in the SES sandbox and the recipient is not verified (request production access)");
    return err("unverified_sender", "an address is not verified");
  }
  if (["TooManyRequestsException", "ThrottlingException", "Throttling"].includes(type) || status === 429 || (type === "LimitExceededException" && /sending rate/i.test(detail)))
    return err("throttled", "sending too fast");
  if (type === "LimitExceededException") return err("rejected", "a sending quota is exceeded", false);
  if (SES_AUTH_ERRORS.includes(type) || status === 401 || status === 403) return err("auth", "the credentials were refused");
  if (["AccountSuspendedException", "SendingPausedException", "MessageRejected"].includes(type)) return err("rejected", "the message was rejected", false);
  if (status >= 400 && status < 500) return err("invalid_request", "invalid request", false);
  return err("unknown", `HTTP ${status}`, status >= 500);
}

/** Any SMTP server, e.g. smtps://user:pass@smtp.example.com:465 or smtp://user:pass@host:587 (STARTTLS). */
export function smtpTransport(opts: { url: string } | { transporter: nodemailer.Transporter }): EmailTransport {
  const transporter =
    "transporter" in opts ? opts.transporter : nodemailer.createTransport(opts.url, { connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 });
  return {
    name: "smtp",
    async send(m) {
      const info = (await transporter.sendMail({ from: m.from, to: m.to, subject: m.subject, text: m.text, html: m.html, headers: m.headers })) as { messageId?: unknown } | undefined;
      return { messageId: typeof info?.messageId === "string" ? info.messageId : undefined };
    },
  };
}

// --- Configuration -------------------------------------------------------------------------------

/** A resolved email configuration (from the settings center or the environment). */
export type EmailConfig = {
  provider?: string;
  from?: string;
  resendApiKey?: string;
  sesRegion?: string;
  sesAccessKeyId?: string;
  sesSecretAccessKey?: string;
  sesConfigurationSet?: string;
  smtpUrl?: string;
  /** The sender's display name (the brand's `emailFromName`); default: the deployment brand from BRAND_* (see `brandSender`). */
  senderName?: string;
  /** True when the name must replace one EMAIL_FROM gives (BRAND_EMAIL_FROM_NAME is set); else it only fills in a bare address. */
  senderNameOverride?: boolean;
};

/**
 * The sender display name for a brand: BRAND_EMAIL_FROM_NAME (always applied), else the brand name (applied only when
 * EMAIL_FROM has no name of its own).
 */
export const brandSender = (brand: Brand, env: Record<string, string | undefined> = process.env): Pick<EmailConfig, "senderName" | "senderNameOverride"> => ({
  senderName: brand.emailFromName,
  senderNameOverride: !!env.BRAND_EMAIL_FROM_NAME?.trim(),
});

export const EMAIL_PROVIDERS = ["log", "resend", "ses", "smtp"] as const;
/** The development sender's address; its display name is the brand's. */
const DEV_FROM = "noreply@localhost";

/** Builds the transport for a configuration; throws a clear error naming what is missing (never a secret's value). */
export function emailTransportFromConfig(cfg: EmailConfig, deps: { fetch?: typeof fetch } & RetryOpts = {}): { transport: EmailTransport; from: string } {
  const provider = (cfg.provider || "log").toLowerCase();
  // The sender's display name is the brand's (BRAND_EMAIL_FROM_NAME, else the brand name) unless EMAIL_FROM names one itself.
  const sender = cfg.senderName !== undefined ? cfg : brandSender(deploymentBrand());
  const named = (address: string) => (sender.senderName ? senderWithName(address, sender.senderName, !!sender.senderNameOverride) : address);
  if (provider === "log") return { transport: logTransport, from: named(cfg.from?.trim() || DEV_FROM) };
  if (!(EMAIL_PROVIDERS as readonly string[]).includes(provider)) throw new Error(`Unknown EMAIL_PROVIDER "${provider}" (log, resend, ses or smtp)`);
  const from = cfg.from?.trim() && named(cfg.from.trim());
  if (!from) throw new Error(`The sender (EMAIL_FROM, setting email.from) is required when the email provider is ${provider}`);
  const missing = (env: string, key: string) => new Error(`${env} (or ${env}_FILE, setting ${key}) is required when the email provider is ${provider}`);
  if (provider === "resend") {
    if (!cfg.resendApiKey) throw missing("RESEND_API_KEY", "email.resendApiKey");
    return { transport: resendTransport({ apiKey: cfg.resendApiKey, ...deps }), from };
  }
  if (provider === "ses") {
    if (!cfg.sesAccessKeyId) throw missing("SES_ACCESS_KEY_ID", "email.sesAccessKeyId");
    if (!cfg.sesSecretAccessKey) throw missing("SES_SECRET_ACCESS_KEY", "email.sesSecretAccessKey");
    const transport = sesTransport({
      region: cfg.sesRegion || "us-east-1",
      accessKeyId: cfg.sesAccessKeyId,
      secretAccessKey: cfg.sesSecretAccessKey,
      configurationSet: cfg.sesConfigurationSet || undefined,
      ...deps,
    });
    return { transport, from };
  }
  if (!cfg.smtpUrl) throw missing("SMTP_URL", "email.smtpUrl");
  return { transport: smtpTransport({ url: cfg.smtpUrl }), from };
}

/** The email section of the settings center (`store.values("email")`) as an `EmailConfig`. */
export const emailConfigFromSettings = (v: Record<string, string | undefined>): EmailConfig => ({
  provider: v["email.provider"],
  from: v["email.from"],
  resendApiKey: v["email.resendApiKey"],
  sesRegion: v["email.sesRegion"],
  sesAccessKeyId: v["email.sesAccessKeyId"],
  sesSecretAccessKey: v["email.sesSecretAccessKey"],
  sesConfigurationSet: v["email.sesConfigurationSet"],
  smtpUrl: v["email.smtpUrl"],
});

/**
 * EMAIL_PROVIDER: `resend` (RESEND_API_KEY), `ses` (SES_REGION, SES_ACCESS_KEY_ID, SES_SECRET_ACCESS_KEY, optional
 * SES_CONFIGURATION_SET), `smtp` (SMTP_URL), default `log`. Secrets may come from `NAME_FILE`.
 */
export function emailTransportFromEnv(env: Record<string, string | undefined> = process.env): { transport: EmailTransport; from: string } {
  const secret = (name: string) => envValue(env, name) ?? readSecret(name);
  return emailTransportFromConfig({
    provider: env.EMAIL_PROVIDER,
    from: env.EMAIL_FROM,
    resendApiKey: secret("RESEND_API_KEY"),
    sesRegion: env.SES_REGION,
    sesAccessKeyId: secret("SES_ACCESS_KEY_ID"),
    sesSecretAccessKey: secret("SES_SECRET_ACCESS_KEY"),
    sesConfigurationSet: env.SES_CONFIGURATION_SET,
    smtpUrl: secret("SMTP_URL"),
    ...brandSender(deploymentBrand(env), env),
  });
}

/** A transport that follows the settings center: the current provider and sender, rebuilt only when email settings change. */
export interface SettingsEmailTransport extends EmailTransport {
  /** The transport and sender for the current settings (throws when they are incomplete). */
  current(): Promise<{ transport: EmailTransport; from: string }>;
  /** The current sender. */
  from(): Promise<string>;
}

/**
 * Hot reload (issue #42): every send resolves the email settings (environment > database > default, cached a few
 * seconds by the store) and rebuilds the underlying transport only when `store.fingerprint("email")` changes, so an
 * admin switching from Resend to SES takes effect without a restart. `name` is the provider last resolved.
 */
export function settingsTransport(store: Pick<SettingsStore, "values" | "fingerprint">, deps: { fetch?: typeof fetch } & RetryOpts = {}): SettingsEmailTransport {
  let name = "settings";
  let built: { fp: string; result: { transport: EmailTransport; from: string } | null; error: unknown } | null = null;
  const current = async () => {
    // The brand section too: the sender's display name follows the brand name set in the settings center.
    const fp = `${await store.fingerprint("email")}.${await store.fingerprint("brand")}`;
    if (!built || built.fp !== fp) {
      const values = await store.values("email");
      name = (values["email.provider"] || "log").toLowerCase();
      try {
        const sender = brandSender(await settingsBrand(store));
        built = { fp, result: emailTransportFromConfig({ ...emailConfigFromSettings(values), ...sender }, deps), error: null };
      } catch (error) {
        built = { fp, result: null, error };
      }
    }
    if (!built.result) throw built.error;
    return built.result;
  };
  return {
    get name() {
      return name;
    },
    current,
    from: async () => (await current()).from,
    async send(m) {
      const { transport, from } = await current();
      return transport.send({ ...m, from: m.from || from });
    },
  };
}

// --- Suppression ---------------------------------------------------------------------------------

export type SuppressionReason = "bounce" | "complaint";

/** Marks an address undeliverable (a permanent bounce or a complaint): mail to it is skipped from now on. */
export async function suppressEmail(db: Db, input: { email: string; reason: SuppressionReason; provider: string; detail?: string | null }) {
  const email = emailAddressOf(input.email);
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) return false;
  const t = schema.emailSuppressions;
  const detail = input.detail ? input.detail.slice(0, 1000) : null;
  await db
    .insert(t)
    .values({ email, reason: input.reason, provider: input.provider, detail })
    .onConflictDoUpdate({ target: t.email, set: { reason: input.reason, provider: input.provider, detail } });
  return true;
}

async function suppressionOf(db: Db, email: string) {
  const t = schema.emailSuppressions;
  const [row] = await db.select({ reason: t.reason, provider: t.provider }).from(t).where(eq(t.email, emailAddressOf(email))).limit(1);
  return row ?? null;
}

export const isEmailSuppressed = async (db: Db, email: string) => (await suppressionOf(db, email)) !== null;

/** Lets mail reach an address again (e.g. after the recipient fixed their mailbox). True when it was suppressed. */
export async function unsuppressEmail(db: Db, email: string) {
  const t = schema.emailSuppressions;
  const rows = await db.delete(t).where(eq(t.email, emailAddressOf(email))).returning({ email: t.email });
  return rows.length > 0;
}

// --- Template ------------------------------------------------------------------------------------

export type EmailBrand = { name: string; color: string; logoUrl: string | null };

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const URL_RE = /https?:\/\/[^\s<>"'）)]+/g;
const absoluteHttpUrl = (value: string | undefined) => {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
};

const linkify = (line: string, color: string) => {
  let out = "";
  let last = 0;
  for (const m of line.matchAll(URL_RE)) {
    const href = absoluteHttpUrl(m[0]);
    if (!href) continue;
    out += `${escapeHtml(line.slice(last, m.index))}<a href="${escapeHtml(href)}" style="color:${color};word-break:break-all">${escapeHtml(m[0])}</a>`;
    last = m.index + m[0].length;
  }
  return out + escapeHtml(line.slice(last));
};

/** "View: https://…" alone on a line (ASCII or full-width colon): a call to action, drawn as a button. */
const ACTION_LINE = /^([^\uFF1A:\s][^\uFF1A:]{0,23})[\uFF1A:]\s*(https?:\/\/\S+)$/;

/**
 * Ends a message with its "View: <link>" button line (`label`), unless its own text already shows the link: a
 * line that is only the link (a reminder's {link}) gives way to the button; a link inside a sentence stays and
 * the button is left out. Either way the link appears once.
 */
export function withActionLink(text: string, label: string, link: string, language: EmailLanguage = "en") {
  const lines = text ? text.split("\n").filter((l) => l.trim() !== link) : [];
  const href = absoluteHttpUrl(link);
  if (!href) return lines;
  return lines.some((l) => l.includes(href)) ? lines : [...lines, "", actionLine(language, label, href)];
}

/** Sans and display stacks for the HTML template. Traditional Chinese uses TC families; everything else the simplified ones. */
export function emailFontFamilies(language: EmailLanguage | undefined): { sans: string; display: string } {
  if (language === "zh-TW") {
    return {
      sans: "-apple-system,BlinkMacSystemFont,'PingFang TC','Noto Sans TC','Microsoft JhengHei',sans-serif",
      display: "Newsreader,'Noto Serif TC',Georgia,serif",
    };
  }
  return {
    sans: "-apple-system,BlinkMacSystemFont,'PingFang SC','Noto Sans SC','Microsoft YaHei',sans-serif",
    display: "Newsreader,'Noto Serif SC',Georgia,serif",
  };
}

/** One "label: link" line with the language's own colon (drawn as a button in HTML). */
export const actionLine = (language: EmailLanguage, label: string, link: string) =>
  translate(language, /* i18n */ { id: "{label}: {link}", comment: "A button line in an email: the button's label, then its link" }, { label, link });

/** The branded HTML version of a plain-text email: community header, paragraphs, buttons for "label：link" lines, grey footer. */
export function renderEmailHtml(m: Pick<EmailMessage, "subject" | "text" | "code" | "unsubscribeUrl" | "language" | "bodyHtml">, brand: EmailBrand) {
  const unsubscribeUrl = absoluteHttpUrl(m.unsubscribeUrl);
  const { primary, primaryForeground } = pageBrandTokens(brand.color);
  const lines = m.text.split("\n");
  const cut = lines.findLastIndex((l) => l.trim() === "—");
  const body = cut === -1 ? lines : lines.slice(0, cut);
  const footer = cut === -1 ? [] : lines.slice(cut + 1).filter((l) => l.trim());
  const blocks: string[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push(`<p style="margin:0 0 16px">${paragraph.map((l) => linkify(l, primary)).join("<br>")}</p>`);
    paragraph = [];
  };
  for (const line of body) {
    const action = line.trim().match(ACTION_LINE);
    const actionHref = action ? absoluteHttpUrl(action[2]) : undefined;
    if (!line.trim()) flush();
    else if (m.code && line.trim() === m.code) {
      flush();
      blocks.push(`<p style="margin:0 0 16px;font-size:32px;font-weight:600;letter-spacing:6px;font-family:ui-monospace,Menlo,monospace">${escapeHtml(m.code)}</p>`);
    } else if (action && actionHref) {
      flush();
      blocks.push(
        `<p style="margin:8px 0 20px"><a href="${escapeHtml(actionHref)}" style="display:inline-block;background:${primary};color:${primaryForeground};text-decoration:none;padding:10px 18px;border-radius:10px;font-weight:600">${escapeHtml(action[1]!.trim())}</a></p>`,
      );
    } else paragraph.push(line);
  }
  flush();
  if (m.bodyHtml !== undefined) blocks.splice(0, blocks.length, m.bodyHtml);
  const footerHtml = [
    ...footer.map((l) => linkify(l, "#6b6560")),
    ...(unsubscribeUrl && !footer.some((l) => l.includes("/unsubscribe/")) ? [`<a href="${escapeHtml(unsubscribeUrl)}" style="color:#6b6560">${escapeHtml(translate(m.language, /* i18n */ { id: "Unsubscribe", comment: "Email footer link" }))}</a>`] : []),
    translate(m.language, /* i18n */ { id: "Sent by {brand}.", comment: "Email footer: who sent the email" }, { brand: escapeHtml(brand.name) }),
  ];
  const logo = brand.logoUrl && /^https:\/\//.test(brand.logoUrl) ? `<img src="${escapeHtml(brand.logoUrl)}" alt="" width="28" height="28" style="vertical-align:middle;border-radius:6px;margin-right:8px">` : "";
  const fonts = emailFontFamilies(m.language);
  return `<!doctype html>
<html lang="${m.language ?? "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(m.subject)}</title></head>
<body style="margin:0;padding:0;background:#f6f4f1;color:#1f1d1a;font-family:${fonts.sans};font-size:15px;line-height:1.6">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f4f1"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;border-top:4px solid ${primary}">
<tr><td style="padding:24px 28px 8px;font-family:${fonts.display};font-size:18px;font-weight:600">${logo}${escapeHtml(brand.name)}</td></tr>
<tr><td style="padding:8px 28px 12px">${blocks.join("\n")}</td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px"><tr><td style="padding:16px 28px;color:#6b6560;font-size:12px;line-height:1.7">${footerHtml.join("<br>")}</td></tr></table>
</td></tr></table>
</body></html>`;
}

/** The deployment brand's name, colour and logo (BRAND_*): the fallback when no community row answers. */
export function fallbackEmailBrand(): EmailBrand {
  const b = deploymentBrand();
  return { name: b.name, color: b.color, logoUrl: b.logoUrl };
}

/** Name, brand colour and logo of a community (by id; else COMMUNITY_SLUG's, else the oldest); unset parts come from the deployment brand (BRAND_* > settings center > default). */
export async function emailBrand(db: Db, communityId?: string, slug?: string): Promise<EmailBrand> {
  const c = schema.communities;
  const [row] = await db
    .select({ name: c.name, color: c.brandColor, logoUrl: c.logoUrl })
    .from(c)
    .where(communityId ? eq(c.id, communityId) : slug ? eq(c.slug, slug) : undefined)
    .orderBy(asc(c.createdAt))
    .limit(1);
  const b = await settingsBrand(settingsFor(db));
  const fallback = { name: b.name, color: b.color, logoUrl: b.logoUrl };
  return { name: row?.name ?? fallback.name, color: row?.color ?? fallback.color, logoUrl: row?.logoUrl ?? fallback.logoUrl };
}

// --- Mailer --------------------------------------------------------------------------------------

/**
 * The `SendEmail` hook used by auth (API) and the worker: renders the branded HTML, adds List-Unsubscribe headers to
 * optional mail and hands the message to the transport. Errors propagate to the caller (sign-in surfaces them, the
 * worker's outbox retries). Brands are cached for a minute. A logo stored as a same-origin path (`/files/…`) is made
 * absolute with `webUrl`, which serves the files too. `from` may be a function (the settings center's current sender).
 * With `db`, mail to an address in `email_suppressions` (a permanent bounce or a complaint) is skipped and logged, not
 * thrown, so the outbox does not retry it forever.
 */
export function createMailer(opts: {
  db?: Db;
  transport: EmailTransport;
  from: string | (() => string | Promise<string>);
  communitySlug?: string;
  webUrl?: string;
  brand?: (communityId?: string) => Promise<EmailBrand>;
}): SendEmail {
  const cache = new Map<string, { at: number; brand: Promise<EmailBrand> }>();
  const lookup =
    opts.brand ??
    ((communityId?: string) => (opts.db ? emailBrand(opts.db, communityId, opts.communitySlug) : Promise.resolve(fallbackEmailBrand())));
  const brandOf = (communityId?: string) => {
    const key = communityId ?? "";
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.brand;
    const brand = lookup(communityId)
      .then((b) => (b.logoUrl?.startsWith("/") ? { ...b, logoUrl: absoluteWebLink(opts.webUrl, b.logoUrl) ?? null } : b))
      .catch(() => fallbackEmailBrand());
    cache.set(key, { at: Date.now(), brand });
    return brand;
  };
  const suppressed = async (to: string) => {
    if (!opts.db) return null;
    try {
      return await suppressionOf(opts.db, to);
    } catch (error) {
      // A missing table (migrations not run yet) or a lost connection must not stop mail.
      console.error("[email] could not check suppressions", error instanceof Error ? error.message : error);
      return null;
    }
  };
  return async (m) => {
    const blocked = await suppressed(m.to);
    if (blocked) {
      console.warn(`[email] skipped to=${m.to} subject=${m.subject}: address suppressed (${blocked.reason} via ${blocked.provider})`);
      return;
    }
    const brand = await brandOf(m.communityId);
    const headers: Record<string, string> = { ...m.headers };
    const unsubscribeUrl = absoluteHttpUrl(m.unsubscribeUrl);
    if (unsubscribeUrl) {
      headers["List-Unsubscribe"] = `<${unsubscribeUrl}>`;
      headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
    }
    const from = typeof opts.from === "function" ? await opts.from() : opts.from;
    await opts.transport.send({ from, to: m.to, subject: m.subject, text: m.text, html: m.html ?? renderEmailHtml({ ...m, unsubscribeUrl }, brand), headers });
  };
}

/**
 * The instance's mailer: provider, sender and keys from the settings center (environment variables win, then the
 * values admins set in the app or over MCP), switched without a restart (see `settingsTransport`).
 */
export function mailerFromEnv(db: Db, communitySlug = process.env.COMMUNITY_SLUG, webUrl = process.env.WEB_URL) {
  const transport = settingsTransport(settingsFor(db));
  // Resolve once at startup so `transport.name` is known and an incomplete configuration shows in the log early.
  transport.current().catch((error) => console.error("[email]", error instanceof Error ? error.message : error));
  return { transport, sendEmail: createMailer({ db, transport, from: () => transport.from(), communitySlug, webUrl }) };
}


/**
 * Settings test send (issue #42): sends a short email to `to` with the current email settings and returns the
 * provider's message id or the classified reason it failed. Provider and configuration errors are returned, not thrown;
 * messages never contain secret values. Instance admins only.
 */
export async function testEmailSettings(
  ctx: Ctx,
  input: { to: string },
  deps: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ ok: boolean; provider: string; from: string | null; messageId: string | null; error: { code: string; message: string } | null }> {
  await assertSettingsAdmin(ctx, "settings.write");
  const to = input.to?.trim() ?? "";
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to)) throw new DomainError("BAD_REQUEST", "Enter an email address to send the test to");
  const values = await settingsStoreOf(ctx).values("email");
  const provider = (values["email.provider"] || "log").toLowerCase();
  let from: string | null = values["email.from"] ?? null;
  const secrets = [values["email.resendApiKey"], values["email.sesSecretAccessKey"], values["email.smtpUrl"], values["email.resendWebhookSecret"]];
  try {
    const built = emailTransportFromConfig({ ...emailConfigFromSettings(values), ...brandSender(await settingsBrand(settingsStoreOf(ctx))) }, deps);
    from = built.from;
    const brand = await emailBrand(ctx.db, ctx.viewer.communityId).catch(() => fallbackEmailBrand());
    const language = await viewerLanguage(ctx).catch(() => "en" as const);
    const subject = translate(language, /* i18n */ { id: "Test email" });
    const text = [
      translate(language, /* i18n */ { id: "This is a test email from {brand}, sent with {provider}." }, { brand: brand.name, provider }),
      "",
      translate(language, /* i18n */ { id: "If you can read this, email delivery works." }),
      "—",
      translate(language, /* i18n */ { id: "Sent at {time}" }, { time: new Date().toISOString() }),
    ].join("\n");
    const result = await built.transport.send({ from, to, subject, text, html: renderEmailHtml({ subject, text, language }, brand), headers: {} });
    return { ok: true, provider, from, messageId: (result && result.messageId) || null, error: null };
  } catch (error) {
    const code = error instanceof EmailSendError ? error.code : error instanceof Error && /required|Unknown EMAIL_PROVIDER|Invalid SES region/.test(error.message) ? "not_configured" : "unknown";
    const message = redact(error instanceof Error ? error.message : String(error), secrets).slice(0, 600);
    return { ok: false, provider, from, messageId: null, error: { code, message } };
  }
}

// --- Sign-in -------------------------------------------------------------------------------------

/** The magic-link sign-in email's subject and text (auth sends it). */
export function signInLinkEmail(language: EmailLanguage, url: string) {
  return {
    subject: translate(language, /* i18n */ { id: "Your sign-in link" }),
    text: [
      translate(language, /* i18n */ { id: "Click the link below to sign in. It works for 5 minutes." }),
      "",
      actionLine(language, translate(language, /* i18n */ { id: "Sign in", comment: "Email button" }), url),
      "",
      translate(language, /* i18n */ { id: "If this wasn't you, you can ignore this email." }),
    ].join("\n"),
  };
}

/** The sign-in code email's subject and text (auth sends it; the line holding only the code is drawn large). */
export function signInCodeEmail(language: EmailLanguage, code: string) {
  return {
    subject: translate(language, /* i18n */ { id: "Code {code}", comment: "Sign-in code email subject" }, { code }),
    text: [translate(language, /* i18n */ { id: "Your code (valid for 5 minutes):" }), "", code, "", translate(language, /* i18n */ { id: "If this wasn't you, you can ignore this email." })].join("\n"),
  };
}

// --- Purchases -----------------------------------------------------------------------------------

/**
 * The buyer's confirmation after paying for a course or an access group, once or as a subscription: what they bought,
 * the amount and the button to it. A guest buyer also gets how to sign in with the payment email (a new account is told
 * it was made). Transactional: no unsubscribe. Stripe's own receipt stays on; this is not a receipt.
 */
export function purchaseConfirmationEmail(input: {
  to: string;
  language: EmailLanguage;
  communityId?: string;
  kind: "course" | "group";
  subscription: boolean;
  name: string;
  priceDisplay: string;
  url: string;
  /** Guest purchases: where to sign in with this email; `newAccount` when the account was made at checkout. */
  signIn?: { url: string; newAccount: boolean };
  /** Subscriptions: where the member manages or cancels it. */
  manageUrl?: string;
}): EmailMessage {
  const l = input.language;
  const lines = [
    input.subscription
      ? translate(l, /* i18n */ { id: "Thank you for subscribing. You now have access to \"{name}\"." }, { name: input.name })
      : input.kind === "course"
        ? translate(l, /* i18n */ { id: "Thank you for your purchase. You now have access to \"{course}\"." }, { course: input.name })
        : translate(l, /* i18n */ { id: "Thank you for your purchase. You now have access to \"{name}\"." }, { name: input.name }),
    "",
    translate(l, /* i18n */ { id: "Amount paid: {price}" }, { price: input.priceDisplay }),
    ...(input.signIn
      ? [
          "",
          input.signIn.newAccount
            ? translate(l, /* i18n */ { id: "We created your account with this email ({email}). Sign in any time with a one-time link or code: {link}" }, { email: input.to, link: input.signIn.url })
            : translate(l, /* i18n */ { id: "Sign in with this email ({email}) to open it, using a one-time link or code: {link}" }, { email: input.to, link: input.signIn.url }),
        ]
      : []),
    ...(input.manageUrl ? ["", translate(l, /* i18n */ { id: "Your subscription renews automatically. Manage or cancel it any time: {link}" }, { link: input.manageUrl })] : []),
    "",
    actionLine(l, input.kind === "course" ? translate(l, /* i18n */ { id: "Start learning" }) : translate(l, /* i18n */ { id: "Get started", comment: "Email button after buying access to a group" }), input.url),
    "—",
    translate(l, /* i18n */ { id: "Your payment receipt comes separately from Stripe. Reply to this email if anything looks wrong." }),
  ];
  return {
    to: input.to,
    language: input.language,
    communityId: input.communityId,
    subject:
      input.kind === "course"
        ? translate(l, /* i18n */ { id: "You're enrolled: {course}" }, { course: input.name })
        : translate(l, /* i18n */ { id: "You're in: {name}", comment: "Email subject after buying access to a group" }, { name: input.name }),
    text: lines.join("\n"),
  };
}

/** The buyer's notice after a full refund: the access that came with the purchase has ended. Transactional. */
export function purchaseRefundEmail(input: { to: string; language: EmailLanguage; communityId?: string; name: string; refundDisplay: string }): EmailMessage {
  const l = input.language;
  return {
    to: input.to,
    language: input.language,
    communityId: input.communityId,
    subject: translate(l, /* i18n */ { id: "Refund issued: {name}" }, { name: input.name }),
    text: [
      translate(l, /* i18n */ { id: "We refunded your payment for \"{name}\" ({amount}). The access that came with this purchase has ended." }, { name: input.name, amount: input.refundDisplay }),
      "",
      translate(l, /* i18n */ { id: "Refunds usually take 5 to 10 business days to show on your statement." }),
      "—",
      translate(l, /* i18n */ { id: "Reply to this email if you have any questions." }),
    ].join("\n"),
  };
}

// --- Newsletter ----------------------------------------------------------------------------------

/** Double opt-in: the email a visitor gets after signing up on the public form. Nothing is sent to them until they confirm. */
export function newsletterConfirmationEmail(language: EmailLanguage, input: { community: string; confirmUrl: string }) {
  return {
    subject: translate(language, /* i18n */ { id: "Confirm your subscription to {community}" }, input),
    text: [
      translate(language, /* i18n */ { id: "Someone, hopefully you, asked to get emails from {community}. Confirm to start receiving them." }, input),
      "",
      actionLine(language, translate(language, /* i18n */ { id: "Confirm subscription", comment: "Email button" }), input.confirmUrl),
      "",
      translate(language, /* i18n */ { id: "If this wasn't you, ignore this email and you won't hear from us." }),
    ].join("\n"),
  };
}

/** The footer every newsletter broadcast carries: why they get it, the one-click unsubscribe link and the sender's postal address. */
export function newsletterFooter(language: EmailLanguage, input: { community: string; unsubscribeUrl: string; postalAddress: string }) {
  return [
    "—",
    translate(language, /* i18n */ { id: "You get this email because you subscribed to {community}." }, input),
    translate(language, /* i18n */ { id: "Unsubscribe: {link}", comment: "Newsletter email footer" }, { link: input.unsubscribeUrl }),
    ...input.postalAddress.split("\n").map((l) => l.trim()).filter(Boolean),
  ];
}
