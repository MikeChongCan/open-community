/**
 * Hermes on iOS ships no Intl.PluralRules, and Lingui needs it for every `plural` / `selectordinal` message: without it a
 * screen with a count throws "undefined cannot be used as a constructor". This is the CLDR rule set for the app's
 * languages (en, es, fr, zh), installed only where the runtime has none. Import it before any message is rendered.
 */
type Category = "zero" | "one" | "two" | "few" | "many" | "other";
type Options = { type?: "cardinal" | "ordinal"; minimumFractionDigits?: number };

/** CLDR operands: i = integer digits, v = number of visible fraction digits. */
function operands(n: number, minimumFractionDigits = 0) {
  const abs = Math.abs(n);
  const text = String(abs);
  const fraction = text.includes(".") ? text.split(".")[1]!.length : 0;
  return { n: abs, i: Math.floor(abs), v: Math.max(fraction, minimumFractionDigits) };
}

const millions = (i: number, v: number) => i !== 0 && i % 1_000_000 === 0 && v === 0;

const RULES: Record<string, { cardinal: (n: number, i: number, v: number) => Category; ordinal: (n: number) => Category }> = {
  en: {
    cardinal: (_n, i, v) => (i === 1 && v === 0 ? "one" : "other"),
    ordinal: (n) => {
      const d = n % 10;
      const h = n % 100;
      if (d === 1 && h !== 11) return "one";
      if (d === 2 && h !== 12) return "two";
      if (d === 3 && h !== 13) return "few";
      return "other";
    },
  },
  es: {
    cardinal: (n, i, v) => (n === 1 ? "one" : millions(i, v) ? "many" : "other"),
    ordinal: (n) => ((n % 10 === 1 || n % 10 === 3) && n % 100 !== 11 ? "one" : "other"),
  },
  fr: {
    cardinal: (_n, i, v) => (i === 0 || i === 1 ? "one" : millions(i, v) ? "many" : "other"),
    ordinal: (n) => (n === 1 ? "one" : "other"),
  },
  zh: { cardinal: () => "other", ordinal: () => "other" },
};

const CATEGORIES: Record<string, { cardinal: Category[]; ordinal: Category[] }> = {
  en: { cardinal: ["one", "other"], ordinal: ["few", "one", "other", "two"] },
  es: { cardinal: ["many", "one", "other"], ordinal: ["one", "other"] },
  fr: { cardinal: ["many", "one", "other"], ordinal: ["one", "other"] },
  zh: { cardinal: ["other"], ordinal: ["other"] },
};

function language(locales?: string | readonly string[]): string {
  const list = locales === undefined ? [] : typeof locales === "string" ? [locales] : locales;
  for (const tag of list) {
    const lang = tag.toLowerCase().split(/[-_]/)[0]!;
    if (lang in RULES) return lang;
  }
  return "en";
}

export class PluralRules {
  readonly #lang: string;
  readonly #type: "cardinal" | "ordinal";
  readonly #minimumFractionDigits: number;

  constructor(locales?: string | readonly string[], options: Options = {}) {
    this.#lang = language(locales);
    this.#type = options.type ?? "cardinal";
    this.#minimumFractionDigits = options.minimumFractionDigits ?? 0;
  }

  select(value: number): Category {
    const { n, i, v } = operands(Number(value), this.#minimumFractionDigits);
    const rules = RULES[this.#lang]!;
    return this.#type === "ordinal" ? (v === 0 ? rules.ordinal(n) : "other") : rules.cardinal(n, i, v);
  }

  resolvedOptions() {
    return {
      locale: this.#lang,
      type: this.#type,
      minimumIntegerDigits: 1,
      minimumFractionDigits: this.#minimumFractionDigits,
      maximumFractionDigits: 3,
      pluralCategories: CATEGORIES[this.#lang]![this.#type],
    };
  }

  static supportedLocalesOf(locales?: string | readonly string[]): string[] {
    const list = locales === undefined ? [] : typeof locales === "string" ? [locales] : [...locales];
    return list.filter((tag) => tag.toLowerCase().split(/[-_]/)[0]! in RULES);
  }
}

if (typeof Intl.PluralRules !== "function") {
  (Intl as unknown as { PluralRules: unknown }).PluralRules = PluralRules;
}
