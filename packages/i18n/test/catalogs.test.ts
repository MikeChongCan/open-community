import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { LOCALES, SOURCE_LOCALE } from "../src/index";
import { CATALOG_DIRS, placeholders, readPo } from "../tools/po";

/**
 * Every catalog (web, mobile, shared, server) is complete in every locale: each source message has a translation,
 * the translation is valid ICU, and it keeps the source's placeholders and tags (so values and links are not lost).
 */

const key = (e: { context?: string; id: string }) => `${e.context ?? ""}\u0004${e.id}`;

for (const [name, dir] of CATALOG_DIRS) {
  describe(`${name} catalog`, () => {
    const source = readPo(path.join(dir, `${SOURCE_LOCALE}.po`)).filter((e) => !e.obsolete);
    const sourceText = new Map(source.map((e) => [key(e), e.str || e.id]));

    test("source messages are valid ICU", () => {
      const invalid = source.filter((e) => {
        try {
          placeholders(e.str || e.id);
          return false;
        } catch {
          return true;
        }
      });
      expect(invalid.map((e) => e.id)).toEqual([]);
    });

    for (const locale of LOCALES.filter((l) => l !== SOURCE_LOCALE)) {
      test(`${locale} translates every message and keeps placeholders`, () => {
        const file = path.join(dir, `${locale}.po`);
        expect(existsSync(file)).toBe(true);
        const entries = new Map(readPo(file).filter((e) => !e.obsolete).map((e) => [key(e), e]));
        const missing: string[] = [];
        const broken: string[] = [];
        for (const [k, text] of sourceText) {
          const entry = entries.get(k);
          if (!entry || !entry.str.trim()) {
            missing.push(text);
            continue;
          }
          try {
            const want = placeholders(text);
            const got = placeholders(entry.str);
            if (want.args.join() !== got.args.join() || want.tags.join() !== got.tags.join()) broken.push(`${text} => ${entry.str}`);
          } catch {
            broken.push(`${text} => ${entry.str} (invalid ICU)`);
          }
        }
        expect(missing).toEqual([]);
        expect(broken).toEqual([]);
      });
    }
  });
}
