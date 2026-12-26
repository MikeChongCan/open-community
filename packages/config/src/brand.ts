import { matchLocale, type Locale } from "@terminus/i18n";

/**
 * The deployment's brand: the one place the product name, domain, logo, colour, sender name, legal entity, support email,
 * social links, default language and refund terms come from. Read from BRAND_* environment variables by the API and worker
 * (`brandFromEnv(process.env)`); the API hands the same values to the web app by injecting them into index.html (see
 * `injectBrand`) and at `GET /api/public/brand`, so one Docker image serves any brand and the brand lives only in the
 * runtime environment. Isomorphic: no Node or DOM APIs, so the web app imports the types and defaults too.
 *
 * Generic builds stay neutral ("Community"); a branded deployment sets the BRAND_* values.
 * A community's own name, logo and colour (the `communities` row, edited by admins) still win where a page or email is
 * about that community; the brand is the deployment's fallback and the name of the product itself (legal pages, <title>).
 */

export type BrandLocale = Locale;
export type BrandLink = { label: string; url: string };

export type Brand = {
  /** Product name in page titles, emails, legal text. BRAND_NAME, default "Community". */
  name: string;
  /** Short name for the home screen (PWA). BRAND_SHORT_NAME, default `name`. */
  shortName: string;
  /** One line about the product (PWA manifest, meta description). BRAND_DESCRIPTION. */
  description: string;
  /** Public web URL without a trailing slash: WEB_URL, else BETTER_AUTH_URL, else "". */
  webUrl: string;
  /** Bare host name: BRAND_DOMAIN, else the host of `webUrl`, else "". */
  domain: string;
  /** An https:// logo (square works best). BRAND_LOGO_URL. */
  logoUrl: string | null;
  /** Browser tab icon. BRAND_FAVICON_URL, default `logoUrl`. */
  faviconUrl: string | null;
  /** #RRGGBB accent. BRAND_COLOR, default #3354E8 (the same as @terminus/contract's DEFAULT_BRAND_COLOR). */
  color: string;
  /** Display name on outgoing email when EMAIL_FROM has none (or always, when set). BRAND_EMAIL_FROM_NAME, default `name`. */
  emailFromName: string;
  /** Where people write for help, data requests and refunds. BRAND_SUPPORT_EMAIL. */
  supportEmail: string | null;
  /** The company that operates the service, as named in the Chinese legal text. BRAND_LEGAL_ENTITY. */
  legalEntity: string | null;
  /** The same company in the English legal text. BRAND_LEGAL_ENTITY_EN, default `legalEntity`. */
  legalEntityEn: string | null;
  /** Language of pages that have no per-person language (legal pages, <html lang>). BRAND_DEFAULT_LOCALE: en, zh-CN, zh-TW, es or fr (other tags are matched, e.g. zh-Hant is zh-TW). */
  defaultLocale: BrandLocale;
  /** BRAND_SOCIAL_LINKS: comma-separated `Label=https://…` pairs. */
  socialLinks: BrandLink[];
  /** Refund window and progress cap of the default refund policy. BRAND_REFUND_DAYS (14), BRAND_REFUND_MAX_PROGRESS_PERCENT (30). */
  refund: { days: number; maxProgressPercent: number };
  /** Replaces the eligibility paragraph of the refund policy when the operator words it differently. BRAND_REFUND_POLICY_ZH / _EN. */
  refundPolicyText: { zh: string | null; en: string | null };
};

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export const DEFAULT_BRAND: Brand = {
  name: "Community",
  shortName: "Community",
  description: "",
  webUrl: "",
  domain: "",
  logoUrl: null,
  faviconUrl: null,
  color: "#3354E8",
  emailFromName: "Community",
  supportEmail: null,
  legalEntity: null,
  legalEntityEn: null,
  defaultLocale: "zh-CN",
  socialLinks: [],
  refund: { days: 14, maxProgressPercent: 30 },
  refundPolicyText: { zh: null, en: null },
};

type Env = Record<string, string | undefined>;

const text = (v: string | undefined) => {
  const t = v?.trim();
  return t ? t : null;
};
const httpUrl = (v: string | undefined) => {
  const t = text(v);
  if (!t) return null;
  try {
    const u = new URL(t);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
};
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};
const intIn = (v: string | undefined, min: number, max: number, fallback: number) => {
  const n = Number(v);
  return v?.trim() && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

/** `Label=https://…,Label=https://…`; entries without a valid http(s) URL are dropped. */
export function parseSocialLinks(value: string | undefined): BrandLink[] {
  if (!value) return [];
  return value
    .split(",")
    .map((pair) => {
      const at = pair.indexOf("=");
      const label = pair.slice(0, at).trim();
      const url = httpUrl(pair.slice(at + 1));
      return at > 0 && label && url ? { label, url } : null;
    })
    .filter((l): l is BrandLink => l !== null);
}

/** The brand from environment variables (see the field docs on `Brand`); anything unset or invalid falls back to `DEFAULT_BRAND`. */
export function brandFromEnv(env: Env): Brand {
  const name = text(env.BRAND_NAME) ?? DEFAULT_BRAND.name;
  const webUrl = (httpUrl(env.WEB_URL) ?? httpUrl(env.BETTER_AUTH_URL) ?? "").replace(/\/+$/, "");
  const logoUrl = httpUrl(env.BRAND_LOGO_URL);
  const color = text(env.BRAND_COLOR);
  const legalEntity = text(env.BRAND_LEGAL_ENTITY);
  return {
    name,
    shortName: text(env.BRAND_SHORT_NAME) ?? name,
    description: text(env.BRAND_DESCRIPTION) ?? "",
    webUrl,
    domain: text(env.BRAND_DOMAIN)?.toLowerCase() ?? hostOf(webUrl),
    logoUrl,
    faviconUrl: httpUrl(env.BRAND_FAVICON_URL) ?? logoUrl,
    color: color && HEX_COLOR.test(color) ? color.toUpperCase() : DEFAULT_BRAND.color,
    emailFromName: text(env.BRAND_EMAIL_FROM_NAME) ?? name,
    supportEmail: text(env.BRAND_SUPPORT_EMAIL),
    legalEntity,
    legalEntityEn: text(env.BRAND_LEGAL_ENTITY_EN) ?? legalEntity,
    defaultLocale: matchLocale(env.BRAND_DEFAULT_LOCALE) ?? "zh-CN",
    socialLinks: parseSocialLinks(env.BRAND_SOCIAL_LINKS),
    refund: {
      days: intIn(env.BRAND_REFUND_DAYS, 0, 365, DEFAULT_BRAND.refund.days),
      maxProgressPercent: intIn(env.BRAND_REFUND_MAX_PROGRESS_PERCENT, 0, 100, DEFAULT_BRAND.refund.maxProgressPercent),
    },
    refundPolicyText: { zh: text(env.BRAND_REFUND_POLICY_ZH), en: text(env.BRAND_REFUND_POLICY_EN) },
  };
}

/** A partial brand (e.g. what a page found injected into it) completed with the defaults. */
export function withBrandDefaults(partial: Partial<Brand> | null | undefined): Brand {
  if (!partial || typeof partial !== "object") return DEFAULT_BRAND;
  return {
    ...DEFAULT_BRAND,
    ...partial,
    refund: { ...DEFAULT_BRAND.refund, ...partial.refund },
    refundPolicyText: { ...DEFAULT_BRAND.refundPolicyText, ...partial.refundPolicyText },
    socialLinks: Array.isArray(partial.socialLinks) ? partial.socialLinks : [],
  };
}

/**
 * EMAIL_FROM with the brand's sender name: an explicit BRAND_EMAIL_FROM_NAME always replaces the display name; otherwise a
 * bare address (`noreply@x`) gets the brand name and a `Name <addr>` sender is kept as written.
 */
export function senderWithName(from: string, name: string, override: boolean): string {
  const match = from.match(/^\s*(.*?)\s*<([^<>]+)>\s*$/);
  const address = (match ? match[2]! : from).trim();
  const current = match?.[1]?.trim();
  if (current && !override) return from.trim();
  const display = /[()<>\[\]:;@\\,."]/.test(name) ? `"${name.replace(/["\\]/g, "\\$&")}"` : name;
  return `${display} <${address}>`;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Where index.html wants the brand's head tags (manifest, icon, description, the brand JSON). */
export const BRAND_HEAD_MARKER = "<!-- brand -->";

/** Per-page head tags for server-rendered SEO (public course pages): replace the brand title and description when given. */
export type PageMeta = {
  title: string;
  description?: string;
  /** Absolute URL. */
  canonical?: string;
  /** Absolute image URL for Open Graph and Twitter cards. */
  image?: string;
  type?: "website" | "product" | "article";
  /** schema.org objects, each emitted as one `application/ld+json` script. */
  jsonLd?: unknown[];
  noindex?: boolean;
  /** The page's language for `<html lang>` and `og:locale` (default: the brand's). */
  lang?: Locale;
  /** Absolute URLs of this page in each language (`hreflang`), plus `x-default`. */
  alternates?: { hreflang: string; href: string }[];
};

const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

function pageHead(brand: Brand, page: PageMeta): string[] {
  const meta = (attr: "name" | "property", key: string, value: string | undefined) => (value ? `<meta ${attr}="${key}" content="${escapeHtml(value)}" />` : "");
  return [
    page.noindex ? `<meta name="robots" content="noindex" />` : "",
    page.canonical ? `<link rel="canonical" href="${escapeHtml(page.canonical)}" />` : "",
    ...(page.alternates ?? []).map((a) => `<link rel="alternate" hreflang="${escapeHtml(a.hreflang)}" href="${escapeHtml(a.href)}" />`),
    meta("property", "og:locale", page.lang ? page.lang.replace("-", "_") : undefined),
    meta("property", "og:title", page.title),
    meta("property", "og:description", page.description),
    meta("property", "og:type", page.type ?? "website"),
    meta("property", "og:url", page.canonical),
    meta("property", "og:image", page.image),
    meta("property", "og:site_name", brand.name),
    meta("name", "twitter:card", page.image ? "summary_large_image" : "summary"),
    meta("name", "twitter:title", page.title),
    meta("name", "twitter:description", page.description),
    meta("name", "twitter:image", page.image),
    ...(page.jsonLd ?? []).map((ld) => `<script type="application/ld+json">${scriptJson(ld)}</script>`),
  ];
}

/**
 * index.html for this brand: `<title>`, `<html lang>`, and at `BRAND_HEAD_MARKER` the manifest link, favicon, description and
 * `window.__BRAND__` (read by the web app's lib/brand.ts). Used by the API when it serves the built app and by Vite's dev server.
 * With `page`, its title and description replace the brand's and its SEO tags (canonical, hreflang alternates, Open Graph, Twitter, JSON-LD,
 * robots) are added. `lang` (else `page.lang`, else the brand default) is the request's language for `<html lang>`.
 */
export function injectBrand(html: string, brand: Brand, page?: PageMeta, lang?: Locale): string {
  const json = scriptJson(brand);
  const description = page ? (page.description ?? brand.description) : brand.description;
  const head = [
    `<link rel="manifest" href="/manifest.webmanifest" />`,
    brand.faviconUrl ? `<link rel="icon" href="${escapeHtml(brand.faviconUrl)}" />` : "",
    brand.logoUrl ? `<link rel="apple-touch-icon" href="${escapeHtml(brand.logoUrl)}" />` : "",
    description ? `<meta name="description" content="${escapeHtml(description)}" />` : "",
    `<meta name="application-name" content="${escapeHtml(brand.shortName)}" />`,
    `<meta name="apple-mobile-web-app-title" content="${escapeHtml(brand.shortName)}" />`,
    ...(page ? pageHead(brand, page) : []),
    `<script>window.__BRAND__=${json}</script>`,
  ]
    .filter(Boolean)
    .join("\n    ");
  const title = escapeHtml(page?.title ?? brand.name);
  return html
    .replace(/<title>[^<]*<\/title>/, () => `<title>${title}</title>`)
    .replace(/<html lang="[^"]*"/, `<html lang="${page?.lang ?? lang ?? brand.defaultLocale}"`)
    .replace(BRAND_HEAD_MARKER, () => head);
}

/** The PWA manifest (served at /manifest.webmanifest). Icons are the brand logo when there is one. */
export function webManifest(brand: Brand) {
  return {
    name: brand.name,
    short_name: brand.shortName,
    ...(brand.description ? { description: brand.description } : {}),
    lang: brand.defaultLocale,
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: brand.color,
    icons: brand.logoUrl ? [{ src: brand.logoUrl, sizes: "any", purpose: "any" }] : [],
  };
}
