import { asc, eq } from "drizzle-orm";
import nodemailer from "nodemailer";
import { DEFAULT_BRAND_COLOR, HEX_COLOR } from "@terminus/contract/brand";
import { schema, readSecret, type Db } from "@terminus/db";
import type { EmailLanguage } from "./email-language";
import { absoluteWebLink } from "./web-links";

/**
 * Email: one message shape for every mail we send (sign-in codes, magic links, invitations, notifications, digests, event guests),
 * a branded HTML + text template, and transports chosen by EMAIL_PROVIDER (`resend`, `smtp`, or `log` for development).
 */

export type EmailMessage = {
  to: string;
  /** The recipient's language for the template's own words; absent: Chinese. */
  language?: EmailLanguage;
  subject: string;
  /** The plain-text version. A line holding only "—" starts the footer (shown small and grey in HTML). */
  text: string;
  /** Rendered from `text` when absent. */
  html?: string;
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
  send(message: OutgoingEmail): Promise<void>;
}

// --- Transports ----------------------------------------------------------------------------------

/** Development: prints the plain text (so sign-in codes and links can be copied from the log). */
export const logTransport: EmailTransport = {
  name: "log",
  async send({ to, subject, text }) {
    console.log(`[email] to=${to} subject=${subject}\n${text}`);
  },
};

/** Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email). */
export function resendTransport(opts: { apiKey: string; fetch?: typeof fetch }): EmailTransport {
  const doFetch = opts.fetch ?? fetch;
  return {
    name: "resend",
    async send(m) {
      const res = await doFetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${opts.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ from: m.from, to: [m.to], subject: m.subject, text: m.text, html: m.html, headers: m.headers }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Resend: ${res.status} ${(await res.text()).slice(0, 300)}`);
    },
  };
}

/** Any SMTP server, e.g. smtps://user:pass@smtp.example.com:465 or smtp://user:pass@host:587 (STARTTLS). */
export function smtpTransport(opts: { url: string } | { transporter: nodemailer.Transporter }): EmailTransport {
  const transporter =
    "transporter" in opts ? opts.transporter : nodemailer.createTransport(opts.url, { connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 });
  return {
    name: "smtp",
    async send(m) {
      await transporter.sendMail({ from: m.from, to: m.to, subject: m.subject, text: m.text, html: m.html, headers: m.headers });
    },
  };
}

/** EMAIL_PROVIDER: `resend` (RESEND_API_KEY), `smtp` (SMTP_URL), default `log`. Secrets may come from `NAME_FILE`. */
export function emailTransportFromEnv(env: Record<string, string | undefined> = process.env): { transport: EmailTransport; from: string } {
  const provider = (env.EMAIL_PROVIDER || "log").toLowerCase();
  if (provider === "log") return { transport: logTransport, from: env.EMAIL_FROM || "Terminus <noreply@localhost>" };
  const from = env.EMAIL_FROM;
  if (!from) throw new Error(`EMAIL_FROM is required when EMAIL_PROVIDER=${provider}`);
  if (provider === "resend") {
    const apiKey = readSecret("RESEND_API_KEY");
    if (!apiKey) throw new Error("RESEND_API_KEY (or RESEND_API_KEY_FILE) is required when EMAIL_PROVIDER=resend");
    return { transport: resendTransport({ apiKey }), from };
  }
  if (provider === "smtp") {
    const url = readSecret("SMTP_URL");
    if (!url) throw new Error("SMTP_URL (or SMTP_URL_FILE) is required when EMAIL_PROVIDER=smtp");
    return { transport: smtpTransport({ url }), from };
  }
  throw new Error(`Unknown EMAIL_PROVIDER "${provider}" (resend, smtp or log)`);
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

/** "查看：https://…" alone on a line: a call to action, drawn as a button. */
const ACTION_LINE = /^([^：:\s][^：:]{0,23})[：:]\s*(https?:\/\/\S+)$/;

/**
 * Ends a message with its "查看：<link>" button line (`label`), unless its own text already shows the link: a
 * line that is only the link (a reminder's {链接}) gives way to the button; a link inside a sentence stays and
 * the button is left out. Either way the link appears once.
 */
export function withActionLink(text: string, label: string, link: string, language: EmailLanguage = "zh-CN") {
  const lines = text ? text.split("\n").filter((l) => l.trim() !== link) : [];
  const href = absoluteHttpUrl(link);
  if (!href) return lines;
  return lines.some((l) => l.includes(href)) ? lines : [...lines, "", `${label}${language === "en" ? ": " : "："}${href}`];
}

/** The branded HTML version of a plain-text email: community header, paragraphs, buttons for "label：link" lines, grey footer. */
export function renderEmailHtml(m: Pick<EmailMessage, "subject" | "text" | "code" | "unsubscribeUrl" | "language">, brand: EmailBrand) {
  const unsubscribeUrl = absoluteHttpUrl(m.unsubscribeUrl);
  const color = HEX_COLOR.test(brand.color) ? brand.color : DEFAULT_BRAND_COLOR;
  const lines = m.text.split("\n");
  const cut = lines.findIndex((l) => l.trim() === "—");
  const body = cut === -1 ? lines : lines.slice(0, cut);
  const footer = cut === -1 ? [] : lines.slice(cut + 1).filter((l) => l.trim());
  const blocks: string[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push(`<p style="margin:0 0 16px">${paragraph.map((l) => linkify(l, color)).join("<br>")}</p>`);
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
        `<p style="margin:8px 0 20px"><a href="${escapeHtml(actionHref)}" style="display:inline-block;background:${color};color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:10px;font-weight:600">${escapeHtml(action[1]!)}</a></p>`,
      );
    } else paragraph.push(line);
  }
  flush();
  const footerHtml = [
    ...footer.map((l) => linkify(l, "#6b6560")),
    ...(unsubscribeUrl && !footer.some((l) => l.includes("/unsubscribe/")) ? [`<a href="${escapeHtml(unsubscribeUrl)}" style="color:#6b6560">${m.language === "en" ? "Unsubscribe" : "退订"}</a>`] : []),
    m.language === "en" ? `Sent by ${escapeHtml(brand.name)}.` : `此邮件由 ${escapeHtml(brand.name)} 发送。`,
  ];
  const logo = brand.logoUrl && /^https:\/\//.test(brand.logoUrl) ? `<img src="${escapeHtml(brand.logoUrl)}" alt="" width="28" height="28" style="vertical-align:middle;border-radius:6px;margin-right:8px">` : "";
  return `<!doctype html>
<html lang="${m.language ?? "zh-CN"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(m.subject)}</title></head>
<body style="margin:0;padding:0;background:#f6f4f1;color:#1f1d1a;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Noto Sans SC','Microsoft YaHei',sans-serif;font-size:15px;line-height:1.6">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f4f1"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;border-top:4px solid ${color}">
<tr><td style="padding:24px 28px 8px;font-family:Newsreader,'Noto Serif SC',Georgia,serif;font-size:18px;font-weight:600">${logo}${escapeHtml(brand.name)}</td></tr>
<tr><td style="padding:8px 28px 12px">${blocks.join("\n")}</td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px"><tr><td style="padding:16px 28px;color:#6b6560;font-size:12px;line-height:1.7">${footerHtml.join("<br>")}</td></tr></table>
</td></tr></table>
</body></html>`;
}

/** Name, brand colour and logo of a community (by id; else COMMUNITY_SLUG's, else the oldest). */
export async function emailBrand(db: Db, communityId?: string, slug?: string): Promise<EmailBrand> {
  const c = schema.communities;
  const [row] = await db
    .select({ name: c.name, color: c.brandColor, logoUrl: c.logoUrl })
    .from(c)
    .where(communityId ? eq(c.id, communityId) : slug ? eq(c.slug, slug) : undefined)
    .orderBy(asc(c.createdAt))
    .limit(1);
  return { name: row?.name ?? "Terminus", color: row?.color ?? DEFAULT_BRAND_COLOR, logoUrl: row?.logoUrl ?? null };
}

// --- Mailer --------------------------------------------------------------------------------------

/**
 * The `SendEmail` hook used by auth (API) and the worker: renders the branded HTML, adds List-Unsubscribe headers to
 * optional mail and hands the message to the transport. Errors propagate to the caller (sign-in surfaces them, the
 * worker's outbox retries). Brands are cached for a minute. A logo stored as a same-origin path (`/files/…`) is made
 * absolute with `webUrl`, which serves the files too.
 */
export function createMailer(opts: { db?: Db; transport: EmailTransport; from: string; communitySlug?: string; webUrl?: string; brand?: (communityId?: string) => Promise<EmailBrand> }): SendEmail {
  const cache = new Map<string, { at: number; brand: Promise<EmailBrand> }>();
  const lookup =
    opts.brand ??
    ((communityId?: string) => (opts.db ? emailBrand(opts.db, communityId, opts.communitySlug) : Promise.resolve({ name: "Terminus", color: DEFAULT_BRAND_COLOR, logoUrl: null })));
  const brandOf = (communityId?: string) => {
    const key = communityId ?? "";
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.brand;
    const brand = lookup(communityId)
      .then((b) => (b.logoUrl?.startsWith("/") ? { ...b, logoUrl: absoluteWebLink(opts.webUrl, b.logoUrl) ?? null } : b))
      .catch(() => ({ name: "Terminus", color: DEFAULT_BRAND_COLOR, logoUrl: null }));
    cache.set(key, { at: Date.now(), brand });
    return brand;
  };
  return async (m) => {
    const brand = await brandOf(m.communityId);
    const headers: Record<string, string> = { ...m.headers };
    const unsubscribeUrl = absoluteHttpUrl(m.unsubscribeUrl);
    if (unsubscribeUrl) {
      headers["List-Unsubscribe"] = `<${unsubscribeUrl}>`;
      headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
    }
    await opts.transport.send({ from: opts.from, to: m.to, subject: m.subject, text: m.text, html: m.html ?? renderEmailHtml({ ...m, unsubscribeUrl }, brand), headers });
  };
}

/** The mailer configured from the environment (see `emailTransportFromEnv`). */
export function mailerFromEnv(db: Db, communitySlug = process.env.COMMUNITY_SLUG, webUrl = process.env.WEB_URL) {
  const { transport, from } = emailTransportFromEnv();
  return { transport, sendEmail: createMailer({ db, transport, from, communitySlug, webUrl }) };
}
