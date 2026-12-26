import { i18n, type Messages } from "@lingui/core";
import { htmlLang, isLocale, LOCALE_COOKIE, LOCALE_QUERY, LOCALES, negotiateLocale, type Locale } from "@terminus/i18n";
import { loadSharedMessages } from "@terminus/i18n/shared";
import { useSyncExternalStore } from "react";
import { brand } from "@/lib/brand";

/**
 * The web app's language: the member's own choice when signed in (`useMemberLocale` in the app shell), else `?lang=`,
 * the `lang` cookie, the browser's languages, and the brand's default (see `negotiateLocale`). The app catalog
 * (`src/locales/<locale>.po`, compiled by @lingui/vite-plugin) and the shared one load on demand.
 */

async function loadAppMessages(locale: Locale): Promise<Messages> {
  switch (locale) {
    case "zh-CN":
      return (await import("../locales/zh-CN.po")).messages;
    case "zh-TW":
      return (await import("../locales/zh-TW.po")).messages;
    case "es":
      return (await import("../locales/es.po")).messages;
    case "fr":
      return (await import("../locales/fr.po")).messages;
    default:
      return (await import("../locales/en.po")).messages;
  }
}

const readCookie = () => document.cookie.split("; ").find((c) => c.startsWith(`${LOCALE_COOKIE}=`))?.slice(LOCALE_COOKIE.length + 1) ?? null;

/** Remember a language for the next visit (public pages, signed-out screens). One year. */
export function rememberLocale(locale: Locale) {
  document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=31536000; samesite=lax`;
}

/** The language for this page view before anyone signs in. */
export function initialLocale(): Locale {
  const query = new URLSearchParams(window.location.search).get(LOCALE_QUERY);
  return negotiateLocale({ query, cookie: readCookie(), accept: navigator.languages ?? [navigator.language], fallback: brand.defaultLocale });
}

const loaded = new Set<Locale>();

/** Load one catalog into Lingui. A thrown import is not remembered, so the caller can retry. */
async function loadLocale(locale: Locale) {
  if (loaded.has(locale)) return;
  const [shared, app] = await Promise.all([loadSharedMessages(locale), loadAppMessages(locale)]);
  i18n.load(locale, { ...shared, ...app });
  loaded.add(locale);
}

/**
 * Load and switch to a locale; sets `<html lang>`. A failed catalog is tried once more. At startup (nothing active yet)
 * English is the last resort; when switching, the language already on screen stays. Throws when nothing could be
 * activated, so the caller can still paint or keep the current language.
 */
export async function activateLocale(locale: Locale): Promise<Locale> {
  const candidates: Locale[] = [locale, locale];
  if (locale !== "en" && !isLocale(i18n.locale)) candidates.push("en", "en");
  let last: unknown;
  for (const candidate of candidates) {
    try {
      await loadLocale(candidate);
      if (i18n.locale !== candidate) i18n.activate(candidate);
      document.documentElement.lang = htmlLang(candidate);
      return candidate;
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

/** Switch language because the person asked to (language picker): remember it and apply. */
export async function chooseLocale(locale: Locale) {
  if (!(await switchLocale(locale))) return false;
  rememberLocale(locale);
  return true;
}

/** Apply a locale without remembering it; false (language on screen unchanged) when its catalog would not load. */
export async function switchLocale(locale: Locale) {
  try {
    await activateLocale(locale);
    return true;
  } catch (error) {
    console.warn("[i18n] could not switch language", error);
    return false;
  }
}

const subscribe = (fn: () => void) => i18n.on("change", fn);
/** The active locale, re-rendering on change. */
export const useLocale = (): Locale => useSyncExternalStore(subscribe, () => (isLocale(i18n.locale) ? i18n.locale : "en"));

export { LOCALES };
