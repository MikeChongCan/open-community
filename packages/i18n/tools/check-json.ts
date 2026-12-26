/**
 * Validates a translation JSON against its chunk: every key translated, valid ICU, same placeholders and tags.
 * Usage: bun packages/i18n/tools/check-json.ts <chunk.json> <translations.json>
 * chunk.json: { key: { en: string, ... } }; translations.json: { key: string }
 */
import { readFileSync } from "node:fs";
import { placeholders } from "./po";

const [chunkFile, outFile] = process.argv.slice(2);
const chunk = JSON.parse(readFileSync(chunkFile!, "utf8")) as Record<string, { en: string }>;
let out: Record<string, unknown> = {};
try {
  out = JSON.parse(readFileSync(outFile!, "utf8"));
} catch (e) {
  console.log(`cannot read ${outFile}: ${(e as Error).message}`);
  process.exit(1);
}
const problems: string[] = [];
for (const [k, v] of Object.entries(chunk)) {
  const t = out[k];
  if (typeof t !== "string" || !t.trim()) {
    problems.push(`MISSING ${JSON.stringify(k)}`);
    continue;
  }
  try {
    const a = placeholders(v.en);
    const b = placeholders(t);
    if (a.args.join() !== b.args.join()) problems.push(`ARGS ${JSON.stringify(k)}: want {${a.args}} got {${b.args}}`);
    if (a.tags.join() !== b.tags.join()) problems.push(`TAGS ${JSON.stringify(k)}: want <${a.tags}> got <${b.tags}>`);
  } catch (e) {
    problems.push(`ICU ${JSON.stringify(k)}: ${(e as Error).message} :: ${t}`);
  }
}
const extra = Object.keys(out).filter((k) => !(k in chunk));
if (extra.length) problems.push(`EXTRA keys (ignored): ${extra.length}`);
console.log(problems.length ? problems.join("\n") : `ok: ${Object.keys(chunk).length} translations valid`);
process.exit(problems.some((p) => !p.startsWith("EXTRA")) ? 1 : 0);
