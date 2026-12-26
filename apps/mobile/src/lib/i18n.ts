import { i18n, type Messages } from "@lingui/core";
import { isLocale, negotiateLocale, type Locale } from "@terminus/i18n";
import { messages as sharedEn } from "@terminus/i18n/catalogs/shared/en";
import { messages as sharedEs } from "@terminus/i18n/catalogs/shared/es";
import { messages as sharedFr } from "@terminus/i18n/catalogs/shared/fr";
import { messages as sharedZhCN } from "@terminus/i18n/catalogs/shared/zh-CN";
import { messages as sharedZhTW } from "@terminus/i18n/catalogs/shared/zh-TW";
import { getLocales } from "expo-localization";
import { useSyncExternalStore } from "react";
import { messages as en } from "../locales/en.po";
import { messages as es } from "../locales/es.po";
import { messages as fr } from "../locales/fr.po";
import { messages as zhCN } from "../locales/zh-CN.po";
import { messages as zhTW } from "../locales/zh-TW.po";
import { getPref, setPref } from "./prefs";

/**
 * The app's language: the member's own choice (profile, synced from the server), else the language picked on this
 * device before signing in, else the device's languages, else the community default. All five catalogs are bundled
 * (the app catalog compiled from src/locales/<locale>.po by @lingui/metro-transformer, plus the shared one).
 */

const CATALOGS: Record<Locale, Messages> = {
  en: { ...sharedEn, ...en },
  "zh-CN": { ...sharedZhCN, ...zhCN },
  "zh-TW": { ...sharedZhTW, ...zhTW },
  es: { ...sharedEs, ...es },
  fr: { ...sharedFr, ...fr },
};

const PREF = "locale";

/** The device's languages, best first ("zh-Hant-TW", "fr-FR"). */
export const deviceLanguages = (): string[] => getLocales().map((l) => l.languageTag);

/** Switch the app to a locale (no-op when already active). */
export function activateLocale(locale: Locale) {
  if (i18n.locale === locale) return;
  i18n.loadAndActivate({ locale, messages: CATALOGS[locale] });
}

// Before the first screen: the device's language, so nothing renders untranslated.
activateLocale(negotiateLocale({ device: deviceLanguages() }));

/** Apply the language saved on this device (picked before signing in). */
export async function restoreLocale() {
  const saved = await getPref(PREF);
  if (isLocale(saved)) activateLocale(saved);
}

/**
 * Apply the language for this person: their own choice (or, with null, this device's saved pick, then the device's
 * languages, then the community default).
 */
export async function applyMemberLocale(member: string | null | undefined, community?: string | null) {
  const saved = await getPref(PREF);
  activateLocale(negotiateLocale({ member, cookie: saved, device: deviceLanguages(), community }));
}

/** The person picked a language on this device: remember it and switch. */
export async function chooseLocale(locale: Locale) {
  await setPref(PREF, locale);
  activateLocale(locale);
}

/** Forget this device's pick (the member chose "follow the community/device"). */
export async function clearLocale(community?: string | null) {
  await setPref(PREF, "");
  activateLocale(negotiateLocale({ device: deviceLanguages(), community }));
}

const subscribe = (fn: () => void) => i18n.on("change", fn);
/** The active locale, re-rendering on change. */
export const useLocale = (): Locale => useSyncExternalStore(subscribe, () => (isLocale(i18n.locale) ? i18n.locale : "en"));
