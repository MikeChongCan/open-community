/**
 * The languages the product speaks and how one is picked for a person. Isomorphic (no Node or DOM APIs): the web app,
 * the mobile app, the API and the worker all import it.
 *
 * Source messages are written in English (Lingui macros in the apps, explicit-id descriptors in the packages); every
 * other locale is a gettext `.po` catalog. Traditional Chinese is zh-TW with Taiwan wording, not a character conversion
 * of zh-CN.
 */

export const LOCALES = ["en", "zh-CN", "zh-TW", "es", "fr"] as const;
export type Locale = (typeof LOCALES)[number];

/** The language messages are written in. */
export const SOURCE_LOCALE: Locale = "en";

/** Each language in its own words, for language pickers. */
export const LOCALE_NAMES: Record<Locale, string> = {
  en: "English",
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文（台灣）",
  es: "Español",
  fr: "Français",
};

/** Cookie (web) that remembers a language chosen on public pages by someone who is not signed in. */
export const LOCALE_COOKIE = "lang";
/** Query parameter that picks the language of a public page (`?lang=fr`), for links and hreflang alternates. */
export const LOCALE_QUERY = "lang";

export const isLocale = (value: unknown): value is Locale => typeof value === "string" && (LOCALES as readonly string[]).includes(value);

const TRADITIONAL_REGIONS = new Set(["tw", "hk", "mo"]);

/**
 * The supported locale a language tag means, or null. Accepts BCP 47 tags in any case and with `_`: "zh-Hant-HK",
 * "zh_TW" and "zh-HK" are zh-TW; "zh", "zh-Hans", "zh-SG" are zh-CN; "en-GB" is en, "es-419" is es, "fr-CA" is fr.
 * The legacy value "zh" (the old public-page `?lang=zh`) is zh-CN.
 */
export function matchLocale(tag: string | null | undefined): Locale | null {
  if (!tag) return null;
  const parts = tag.trim().replace(/_/g, "-").toLowerCase().split("-").filter(Boolean);
  const [lang, ...rest] = parts;
  if (!lang) return null;
  if (lang === "zh") {
    if (rest.includes("hant") || rest.some((p) => TRADITIONAL_REGIONS.has(p))) return rest.includes("hans") ? "zh-CN" : "zh-TW";
    return "zh-CN";
  }
  if (lang === "en" || lang === "es" || lang === "fr") return lang;
  return null;
}

/** Language tags from an Accept-Language header, best first (q=0 dropped). */
export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) return [];
  return header
    .split(",")
    .map((part, index) => {
      const [tag = "", ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const quality = q ? Number(q.slice(2)) : 1;
      return { tag: tag.trim(), quality: Number.isFinite(quality) ? quality : 0, index };
    })
    .filter((x) => x.tag && x.tag !== "*" && x.quality > 0)
    .sort((a, b) => b.quality - a.quality || a.index - b.index)
    .map((x) => x.tag);
}

/** The first supported locale among tags (best first), or null. */
export function firstLocale(tags: readonly (string | null | undefined)[]): Locale | null {
  for (const tag of tags) {
    const locale = matchLocale(tag);
    if (locale) return locale;
  }
  return null;
}

export type LocaleSignals = {
  /** The signed-in member's own language (null: none chosen). */
  member?: string | null;
  /** `?lang=` on a web address. */
  query?: string | null;
  /** The `lang` cookie on the web. */
  cookie?: string | null;
  /** The browser's Accept-Language header (server) or `navigator.languages` (web). */
  accept?: string | readonly string[] | null;
  /** The device's preferred languages, best first (mobile). */
  device?: readonly (string | null | undefined)[] | null;
  /** The member's community default language. */
  community?: string | null;
  /** The deployment's default language (BRAND_DEFAULT_LOCALE). */
  fallback?: string | null;
};

/**
 * Picks the language for a person: their own choice wins, then an explicit `?lang=` and the remembered cookie (web),
 * then what the browser or device asks for, then the community's default, then the brand's, then English.
 */
export function negotiateLocale(signals: LocaleSignals): Locale {
  const accept = typeof signals.accept === "string" ? parseAcceptLanguage(signals.accept) : (signals.accept ?? []);
  return (
    matchLocale(signals.member) ??
    matchLocale(signals.query) ??
    matchLocale(signals.cookie) ??
    firstLocale(accept) ??
    firstLocale(signals.device ?? []) ??
    matchLocale(signals.community) ??
    matchLocale(signals.fallback) ??
    SOURCE_LOCALE
  );
}

/** The tag for `<html lang>`, `hreflang` and Intl: our locales are already valid BCP 47. */
export const htmlLang = (locale: Locale): string => locale;

/**
 * The tag to give Intl APIs. Script-qualified for Chinese, which every engine understands (Hermes on Android ignores
 * the region-only "zh-CN" / "zh-TW").
 */
export const intlLocale = (locale: Locale): string => (locale === "zh-CN" ? "zh-Hans-CN" : locale === "zh-TW" ? "zh-Hant-TW" : locale);

/** Chinese runs words together; the others separate them with spaces (for joining name + action phrases). */
export const usesSpaces = (locale: Locale) => locale !== "zh-CN" && locale !== "zh-TW";

/** Translated sentences side by side: "A. B." with a space, "甲。乙。" without (Chinese full stops carry their own spacing). Empty parts are dropped. */
export const joinSentences = (locale: string, parts: readonly (string | null | undefined | false)[]): string =>
  parts.filter(Boolean).join(isLocale(locale) && !usesSpaces(locale) ? "" : " ");

/** Short clauses in a row: "tried 2 times, best 80" / "嘗試 2 次，最高 80" (full-width comma in Chinese). Empty parts are dropped. */
export const joinPhrases = (locale: string, parts: readonly (string | null | undefined | false)[]): string =>
  parts.filter(Boolean).join(isLocale(locale) && !usesSpaces(locale) ? "，" : ", ");
