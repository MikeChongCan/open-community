import { describe, expect, test } from "bun:test";
import { PluralRules } from "./plural-rules";

const NUMBERS = [0, 1, 2, 3, 4, 5, 11, 12, 13, 21, 22, 23, 101, 111, 0.5, 1.5, 2.5, 1_000_000, 2_000_000, 1_500_000];
const LOCALES = ["en", "es", "fr", "zh-CN", "zh-TW"];

describe("PluralRules shim (Hermes on iOS has none)", () => {
  for (const locale of LOCALES) {
    for (const type of ["cardinal", "ordinal"] as const) {
      test(`${locale} ${type} matches the runtime's CLDR rules`, () => {
        const real = new Intl.PluralRules(locale, { type });
        const shim = new PluralRules(locale, { type });
        // Spanish ordinals gained a "one" category in CLDR 48 (ICU 78); older runtimes (CI's Linux Bun) have only
        // "other". The shim follows CLDR 48, so it is compared only against a runtime with the same data.
        if (locale === "es" && type === "ordinal" && !real.resolvedOptions().pluralCategories.includes("one")) {
          expect([...shim.resolvedOptions().pluralCategories].sort()).toEqual(["one", "other"]);
          return;
        }
        for (const n of NUMBERS) expect([n, shim.select(n)]).toEqual([n, real.select(n)]);
        expect([...shim.resolvedOptions().pluralCategories].sort()).toEqual([...real.resolvedOptions().pluralCategories].sort());
      });
    }
  }

  test("unknown languages use English rules", () => {
    expect(new PluralRules("de").select(1)).toBe("one");
    expect(new PluralRules(["xx", "fr"]).select(0)).toBe("one");
  });
});
