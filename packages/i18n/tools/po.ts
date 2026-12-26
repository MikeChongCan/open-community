/**
 * A minimal gettext .po reader for checks and tooling (the catalogs Lingui writes: msgctxt/msgid/msgstr, no plural
 * forms, since Lingui keeps plurals inside ICU messages).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { compileMessageOrThrow, type CompiledMessage } from "@lingui/message-utils/compileMessage";

export type PoEntry = { context?: string; id: string; str: string; comments: string[]; obsolete: boolean };

const unquote = (s: string) => JSON.parse(s.replace(/\t/g, "\\t")) as string;

export function parsePo(text: string): PoEntry[] {
  const entries: PoEntry[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    const lines = block.split("\n").filter((l) => l.trim());
    if (!lines.length) continue;
    const entry: PoEntry = { id: "", str: "", comments: [], obsolete: false };
    let field: "context" | "id" | "str" | null = null;
    for (let line of lines) {
      if (line.startsWith("#~")) {
        entry.obsolete = true;
        line = line.slice(2).trim();
      }
      if (line.startsWith("#")) {
        entry.comments.push(line);
        continue;
      }
      const m = line.match(/^(msgctxt|msgid|msgstr)\s+(".*")$/);
      if (m) {
        field = m[1] === "msgctxt" ? "context" : m[1] === "msgid" ? "id" : "str";
        entry[field] = unquote(m[2]!);
      } else if (line.startsWith('"') && field) {
        entry[field] = (entry[field] ?? "") + unquote(line);
      }
    }
    if (entry.id === "" && !entry.context) continue; // header
    entries.push(entry);
  }
  return entries;
}

export const readPo = (file: string) => parsePo(readFileSync(file, "utf8"));

const repo = path.resolve(import.meta.dirname, "../../..");

/** Every catalog in the repo: [name, directory holding <locale>.po]. */
export const CATALOG_DIRS: [string, string][] = [
  ["web", path.join(repo, "apps/web/src/locales")],
  ["mobile", path.join(repo, "apps/mobile/src/locales")],
  ["shared", path.join(repo, "packages/i18n/locales/shared")],
  ["server", path.join(repo, "packages/i18n/locales/server")],
];

/** ICU argument names (`{name}`, `{count, plural, …}`) and tag indexes (`<0>`) in a message. Throws on invalid ICU. */
export function placeholders(message: string): { args: string[]; tags: string[] } {
  const args = new Set<string>();
  const tags = new Set<string>();
  const walk = (tokens: CompiledMessage) => {
    for (const token of tokens) {
      if (typeof token === "string") {
        for (const m of token.matchAll(/<\/?(\d+)\/?>/g)) tags.add(m[1]!);
        continue;
      }
      const [name, , format] = token;
      if (name !== "#") args.add(name);
      if (format && typeof format === "object") for (const [key, branch] of Object.entries(format)) if (key !== "offset" && Array.isArray(branch)) walk(branch as CompiledMessage);
    }
  };
  walk(compileMessageOrThrow(message));
  return { args: [...args].sort(), tags: [...tags].sort() };
}
