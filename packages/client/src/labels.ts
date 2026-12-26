import { i18n, type MessageDescriptor } from "@lingui/core";
import { usesSpaces } from "@terminus/i18n";
import { currentLocale, intlTag } from "./format";

/** Items as a list in the active language: "a, b, c", in Chinese "甲、乙、丙" (also where Intl.ListFormat is missing, as in Hermes). */
export function formatList(items: string[]) {
  if (typeof Intl.ListFormat !== "function") return items.join(usesSpaces(currentLocale()) ? ", " : "、");
  return new Intl.ListFormat(intlTag(), { type: "conjunction", style: "narrow" }).format(items);
}

/**
 * A table of labels whose values are translated each time they are read (with the app's global Lingui `i18n`), so a
 * module-level table follows the active language: `LABELS[key]`, `Object.entries(LABELS)` and spreads all give text
 * in the language active at that moment. The messages stay extractable (`/* i18n *\/ { id }` at each entry).
 */
export function translatedLabels<K extends string>(messages: Record<K, MessageDescriptor>): { readonly [P in K]: string } {
  const out = {} as { [P in K]: string };
  for (const key of Object.keys(messages) as K[]) Object.defineProperty(out, key, { enumerable: true, get: () => i18n._(messages[key]) });
  return out;
}
