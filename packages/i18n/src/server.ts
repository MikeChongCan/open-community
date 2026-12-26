import { setupI18n, type I18n, type MessageDescriptor, type Messages } from "@lingui/core";
import { messages as serverEn } from "../locales/server/en";
import { messages as serverEs } from "../locales/server/es";
import { messages as serverFr } from "../locales/server/fr";
import { messages as serverZhCN } from "../locales/server/zh-CN";
import { messages as serverZhTW } from "../locales/server/zh-TW";
import { messages as sharedEn } from "../locales/shared/en";
import { messages as sharedEs } from "../locales/shared/es";
import { messages as sharedFr } from "../locales/shared/fr";
import { messages as sharedZhCN } from "../locales/shared/zh-CN";
import { messages as sharedZhTW } from "../locales/shared/zh-TW";
import { LOCALES, matchLocale, SOURCE_LOCALE, type Locale } from "./index";

/**
 * Server-side translation (API and worker): one Lingui instance per locale with the shared and server catalogs, so a
 * job that writes emails to members in different languages never switches a global locale.
 */

const CATALOGS: Record<Locale, Messages> = {
  en: { ...sharedEn, ...serverEn },
  "zh-CN": { ...sharedZhCN, ...serverZhCN },
  "zh-TW": { ...sharedZhTW, ...serverZhTW },
  es: { ...sharedEs, ...serverEs },
  fr: { ...sharedFr, ...serverFr },
};

const instances = new Map<Locale, I18n>();

/** The Lingui instance for a locale (anything unknown: English). */
export function i18nFor(locale: Locale | string | null | undefined): I18n {
  const resolved = matchLocale(locale ?? undefined) ?? SOURCE_LOCALE;
  let i18n = instances.get(resolved);
  if (!i18n) {
    i18n = setupI18n({ locale: resolved, messages: { [resolved]: CATALOGS[resolved] } });
    instances.set(resolved, i18n);
  }
  return i18n;
}

/** Translate one descriptor (`/* i18n *\/ { id: "English text" }`) into a locale. */
export function translate(locale: Locale | string | null | undefined, descriptor: MessageDescriptor, values?: Record<string, unknown>): string {
  return i18nFor(locale)._({ ...descriptor, values: { ...descriptor.values, ...values } });
}

/** The same descriptor in every locale (tests, previews). */
export const translateAll = (descriptor: MessageDescriptor, values?: Record<string, unknown>) =>
  Object.fromEntries(LOCALES.map((l) => [l, translate(l, descriptor, values)])) as Record<Locale, string>;
