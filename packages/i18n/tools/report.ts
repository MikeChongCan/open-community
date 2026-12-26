/**
 * Prints, for one catalog and locale, the messages that are missing or whose translation breaks placeholders/ICU.
 * Usage: bun packages/i18n/tools/report.ts <web|mobile|shared|server> <locale> [--json]
 */
import path from "node:path";
import { CATALOG_DIRS, placeholders, readPo } from "./po";

const [name, locale] = process.argv.slice(2);
const dir = CATALOG_DIRS.find(([n]) => n === name)?.[1];
if (!dir || !locale) throw new Error("usage: report.ts <catalog> <locale>");
const key = (e: { context?: string; id: string }) => (e.context ? `${e.context}\u0004` : "") + e.id;
const source = readPo(path.join(dir, "en.po")).filter((e) => !e.obsolete);
const target = new Map(readPo(path.join(dir, `${locale}.po`)).map((e) => [key(e), e]));
const missing: string[] = [];
const broken: Record<string, string> = {};
for (const e of source) {
  const k = key(e);
  const text = e.str || e.id;
  const t = target.get(k);
  if (!t?.str.trim()) {
    missing.push(k);
    continue;
  }
  try {
    const a = placeholders(text);
    const b = placeholders(t.str);
    if (a.args.join() !== b.args.join() || a.tags.join() !== b.tags.join()) broken[k] = t.str;
  } catch {
    broken[k] = t.str;
  }
}
if (process.argv.includes("--json")) console.log(JSON.stringify({ missing, broken }, null, 1));
else console.log(`${name}/${locale}: ${source.length} messages, ${missing.length} missing, ${Object.keys(broken).length} broken`);
