import { DEFAULT_BRAND, type Brand, type PageMeta } from "@terminus/config/brand";
import { LOCALE_QUERY, LOCALES, type Locale } from "@terminus/i18n";
import { translate } from "@terminus/i18n/server";
import type { PublicCourseCard, PublicCourseDetail } from "@terminus/contract";
import type { SeoOfferOption, SeoPage } from "@terminus/sdk";
import type { z } from "zod";
import type { PageMetaResolver } from "./static";

type Card = z.infer<typeof PublicCourseCard>;
type Detail = z.infer<typeof PublicCourseDetail>;
type Offer = NonNullable<Card["offer"]>;
type OfferInput = Pick<Offer, "amount" | "currency" | "purchasable"> & { priceDisplay?: string; options: SeoOfferOption[] };

/** ISO 4217 currencies without minor units (Stripe's zero-decimal list). */
const ZERO_DECIMAL = new Set(["bif", "clp", "djf", "gnf", "jpy", "kmf", "krw", "mga", "pyg", "rwf", "ugx", "vnd", "vuv", "xaf", "xof", "xpf"]);

/** Public pages listed in the sitemap besides the courses. */
const STATIC_PAGES = ["/", "/learn", "/about", "/terms", "/privacy", "/refund"];

/** The public site root without a trailing slash: brand.webUrl, else the request origin. */
export const siteBase = (brand: Brand, origin: string) => (brand.webUrl || origin).replace(/\/+$/, "");

const absolute = (base: string, url: string | null | undefined) => {
  if (!url) return undefined;
  try {
    return new URL(url, `${base}/`).href;
  } catch {
    return undefined;
  }
};

const clip = (s: string, max = 160) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
};

/** An offer's price in major units as schema.org wants it: "49.00", or "4900" for zero-decimal currencies like JPY. */
export function offerPrice(amount: number, currency: string): string {
  return ZERO_DECIMAL.has(currency.toLowerCase()) ? String(amount) : (amount / 100).toFixed(2);
}

/** UN/CEFACT unit codes for a subscription's billing period. */
const BILLING_UNIT = { month: "MON", year: "ANN" } as const;

/**
 * A schema.org `Offer` for a paid course, priced by its first way to buy. A subscription carries its billing period in a
 * `UnitPriceSpecification`, so "$29 a month" is not read as a one-time $29.
 */
export function offerJsonLd(offer: OfferInput, url: string) {
  const head = offer.options[0] ?? { interval: "one_time" as const, amount: offer.amount, currency: offer.currency };
  const price = offerPrice(head.amount, head.currency);
  const priceCurrency = head.currency.toUpperCase();
  const base = { "@type": "Offer", price, priceCurrency, ...(offer.purchasable ? { availability: "https://schema.org/InStock" } : {}), url };
  if (head.interval === "one_time") return { ...base, category: "Paid" };
  return {
    ...base,
    category: "Subscription",
    priceSpecification: { "@type": "UnitPriceSpecification", price, priceCurrency, billingDuration: 1, billingIncrement: 1, unitCode: BILLING_UNIT[head.interval] },
  };
}

/** A public page's address in one language: the plain URL for the brand's default language, `?lang=<locale>` for the others. */
export const localizedUrl = (url: string, locale: Locale, brand: Brand) => (locale === brand.defaultLocale ? url : `${url}?${LOCALE_QUERY}=${locale}`);

/** `hreflang` alternates of a public page: every language, and `x-default` (the plain URL, served in the visitor's language). */
export const localeAlternates = (url: string, brand: Brand) => [
  ...LOCALES.map((l) => ({ hreflang: l, href: localizedUrl(url, l, brand) })),
  { hreflang: "x-default", href: url },
];

/** The language fields every public page carries: `<html lang>`, its canonical address in that language and the alternates. */
const localized = (url: string, brand: Brand, locale: Locale) => ({ lang: locale, canonical: localizedUrl(url, locale, brand), alternates: localeAlternates(url, brand) });

/** Head tags for one course's public sales page (`/learn/<slug>`): title, description, Open Graph and a schema.org `Course`. */
export function courseMeta(course: Card | Detail, brand: Brand, base: string, locale: Locale = brand.defaultLocale): PageMeta {
  const url = `${base}/learn/${encodeURIComponent(course.slug)}`;
  const description = clip(course.subtitle ?? course.description ?? brand.description);
  const image = absolute(base, course.coverUrl);
  return {
    title: `${course.name} | ${brand.name}`,
    description: description || undefined,
    ...localized(url, brand, locale),
    image,
    type: course.offer ? "product" : "website",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "Course",
        name: course.name,
        ...(description ? { description } : {}),
        url,
        ...(image ? { image } : {}),
        provider: { "@type": "Organization", name: brand.name, url: base },
        ...(course.offer ? { offers: offerJsonLd(course.offer, url) } : {}),
      },
    ],
  };
}

/** Head tags for a module-contributed public page (e.g. `/groups/<slug>`): title, description, Open Graph and schema.org `Product`. */
export function modulePageMeta(page: SeoPage, brand: Brand, base: string, locale: Locale = brand.defaultLocale): PageMeta {
  const url = `${base}${page.path}`;
  const description = clip(page.description ?? brand.description);
  const image = absolute(base, page.image);
  const offers = page.offer
    ? page.offer.options.length > 1
      ? page.offer.options.map((o) => offerJsonLd({ amount: o.amount, currency: o.currency, purchasable: page.offer!.purchasable, options: [o] }, url))
      : offerJsonLd(page.offer, url)
    : undefined;
  return {
    title: `${page.title} | ${brand.name}`,
    description: description || undefined,
    ...localized(url, brand, locale),
    image,
    type: page.offer ? "product" : "website",
    jsonLd: [
      {
        "@context": "https://schema.org",
        // Google requires offers (or reviews) on a Product; a free page is a plain WebPage.
        "@type": page.offer ? "Product" : "WebPage",
        name: page.title,
        ...(description ? { description } : {}),
        url,
        ...(image ? { image } : {}),
        ...(offers ? { brand: { "@type": "Organization", name: brand.name, url: base }, offers } : {}),
      },
    ],
  };
}

/** Head tags for the public catalog (`/learn`): a schema.org `ItemList` of the courses. */
export function catalogMeta(courses: Card[], brand: Brand, base: string, locale: Locale = brand.defaultLocale): PageMeta {
  const url = `${base}/learn`;
  return {
    title: `${translate(locale, /* i18n */ { id: "Courses", comment: "Title of the public course catalog page" })} | ${brand.name}`,
    description: brand.description ? clip(brand.description) : undefined,
    ...localized(url, brand, locale),
    image: brand.logoUrl ?? undefined,
    type: "website",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "ItemList",
        itemListElement: courses.map((c, i) => ({ "@type": "ListItem", position: i + 1, url: `${base}/learn/${encodeURIComponent(c.slug)}`, name: c.name })),
      },
    ],
  };
}

/** The other public pages (home, about, legal): a title in the request's language, canonical and hreflang alternates. */
export function staticPageMeta(path: string, brand: Brand, base: string, locale: Locale): PageMeta {
  const page =
    path === "/about"
      ? translate(locale, /* i18n */ { id: "About", comment: "Page title: the public about page" })
      : path === "/terms"
        ? translate(locale, /* i18n */ { id: "Terms of Service" })
        : path === "/privacy"
          ? translate(locale, /* i18n */ { id: "Privacy Policy" })
          : path === "/refund"
            ? translate(locale, /* i18n */ { id: "Refund Policy" })
            : null;
  return {
    title: page ? `${page} | ${brand.name}` : brand.name,
    description: brand.description ? clip(brand.description) : undefined,
    image: brand.logoUrl ?? undefined,
    type: "website",
    ...localized(path === "/" ? `${base}/` : `${base}${path}`, brand, locale),
  };
}

/** Generic brand-only head tags with `noindex`, for pages that must not be indexed or that do not exist (nothing course-specific). */
export const noindexMeta = (brand: Brand): PageMeta => ({ title: brand.name, noindex: true });

const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/**
 * The head links of the landing page at "/" in `locale`: its canonical address in that language, and alternates for the
 * languages that have a published landing page (plus `x-default`, the plain URL served in the visitor's language).
 */
export function landingHead(base: string, brand: Brand, locale: Locale, published: readonly Locale[]) {
  const url = `${base}/`;
  return {
    base,
    canonical: localizedUrl(url, locale, brand),
    alternates: [...LOCALES.filter((l) => published.includes(l)).map((l) => ({ hreflang: l, href: localizedUrl(url, l, brand) })), { hreflang: "x-default", href: url }],
  };
}

/**
 * sitemap.xml: the home page, the catalog, the legal pages, every public course and module-contributed pages, each with
 * language alternates. `homeLocales`: the languages with a published landing page, when there are any (the home page's
 * alternates are then those).
 */
export function sitemapXml(base: string, courseSlugs: string[], brand: Brand = DEFAULT_BRAND, extraPaths: string[] = [], homeLocales: readonly Locale[] = []): string {
  const urls = [...STATIC_PAGES.map((p) => `${base}${p}`), ...courseSlugs.map((s) => `${base}/learn/${encodeURIComponent(s)}`), ...extraPaths.map((p) => `${base}${p}`)];
  const home = `${base}/`;
  const alternates = (u: string) => (u === home && homeLocales.length ? landingHead(base, brand, brand.defaultLocale, homeLocales).alternates : localeAlternates(u, brand));
  const entry = (u: string) =>
    [`  <url>`, `    <loc>${escapeXml(u)}</loc>`, ...alternates(u).map((a) => `    <xhtml:link rel="alternate" hreflang="${a.hreflang}" href="${escapeXml(a.href)}"/>`), `  </url>`].join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.map(entry).join("\n")}\n</urlset>\n`;
}

/** robots.txt: everything public is allowed; signed-in and private paths are not crawled. */
export function robotsTxt(base: string): string {
  const disallow = ["/admin", "/settings", "/messages", "/notifications", "/rpc", "/api/", "/mcp", "/oauth", "/handoff", "/learn/*/success", "/groups/*/success"];
  return ["User-agent: *", "Allow: /", ...disallow.map((p) => `Disallow: ${p}`), "", `Sitemap: ${base}/sitemap.xml`, ""].join("\n");
}

/**
 * The page-meta resolver for `serveWeb`: `/learn`, `/learn/<slug>` and module-contributed pages (e.g. `/groups/<slug>`)
 * get their own head tags; deeper paths (`/learn/<slug>/success`, `/groups/<slug>/success`) get `noindex`; an unknown,
 * unpublished or secret course or group is a 404 with brand-only `noindex` tags.
 */
export function coursePageMeta(load: {
  courses: () => Promise<Card[]>;
  course: (slug: string) => Promise<Detail | null>;
  modulePages?: { prefix: string; page: (path: string) => Promise<SeoPage | null> }[];
}): PageMetaResolver {
  return async (path, origin, brand, locale = brand.defaultLocale) => {
    const parts = path.replace(/\/+$/, "").split("/").filter(Boolean);
    const base = siteBase(brand, origin);
    const clean = `/${parts.join("/")}`;
    if (parts[0] === "learn") {
      if (parts.length === 1) return { meta: catalogMeta(await load.courses(), brand, base, locale) };
      if (parts.length > 2) return { meta: noindexMeta(brand) };
      let slug: string;
      try {
        slug = decodeURIComponent(parts[1]!);
      } catch {
        return { status: 404, meta: noindexMeta(brand) };
      }
      const course = await load.course(slug);
      return course ? { meta: courseMeta(course, brand, base, locale) } : { status: 404, meta: noindexMeta(brand) };
    }
    if (STATIC_PAGES.includes(clean)) return { meta: staticPageMeta(clean, brand, base, locale) };
    const mod = load.modulePages?.find((m) => clean === m.prefix || clean.startsWith(`${m.prefix}/`));
    if (!mod) return null;
    const prefixDepth = mod.prefix.replace(/\/+$/, "").split("/").filter(Boolean).length;
    if (parts.length === prefixDepth) return null;
    if (parts.length > prefixDepth + 1) return { meta: noindexMeta(brand) };
    const page = await mod.page(clean);
    // Not a public page: a member-only group still opens at this URL for its members, so 200 without indexing.
    return page ? { meta: modulePageMeta(page, brand, base, locale) } : { meta: noindexMeta(brand) };
  };
}
