import type { Locale } from "@terminus/i18n";

/**
 * Member templates (welcome DMs, workflow DMs and comments): `{name}` is the member's name and `{community}` the
 * community's. The Chinese variable names templates were written with before the product spoke other languages
 * (`{名字}`, `{社区名}`) still work, so templates saved then keep working.
 */
export function fillMemberTemplate(template: string, vars: { name?: string; community?: string }) {
  let out = template;
  if (vars.name !== undefined) out = out.replace(/\{(?:name|名字)\}/g, () => vars.name!);
  if (vars.community !== undefined) out = out.replace(/\{(?:community|社区名)\}/g, () => vars.community!);
  return out;
}

/** Whether a template still names the member (the card for several members keeps the variable until each is sent). */
export const namesMember = (template: string) => /\{(?:name|名字)\}/.test(template);

const MODEL_LANGUAGE_NAMES: Record<Locale, string> = {
  en: "English",
  "zh-CN": "Simplified Chinese",
  "zh-TW": "Traditional Chinese (as used in Taiwan)",
  es: "Spanish",
  fr: "French",
};

/** A locale named in English, for instructions to a language model ("Answer in French"). */
export const modelLanguageName = (locale: Locale) => MODEL_LANGUAGE_NAMES[locale];
