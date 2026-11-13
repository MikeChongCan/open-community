/** ProseMirror JSON as the API stores it (see @terminus/contract/richtext for the allowed nodes). */
export type Doc = { type: "doc"; content?: unknown[] };
export type RichNode = { type?: string; text?: string; content?: RichNode[]; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[] };

export const EMPTY_DOC: Doc = { type: "doc", content: [] };

export type MentionPick = { id: string; label: string };

/** "@handle" written in `line`, as text and mention nodes (only for the people picked from the suggestions). */
function lineNodes(line: string, mentions: MentionPick[]): unknown[] {
  if (!line) return [];
  const found = mentions.filter((m) => m.label && line.includes(`@${m.label}`));
  if (found.length === 0) return [{ type: "text", text: line }];
  const escaped = found.map((m) => `@${m.label}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = line.split(new RegExp(`(${escaped.join("|")})`));
  return parts.flatMap((part, i): unknown[] => {
    if (i % 2 === 0) return part ? [{ type: "text", text: part }] : [];
    const m = found.find((x) => `@${x.label}` === part)!;
    return [{ type: "mention", attrs: { id: m.id, label: m.label } }];
  });
}

/**
 * Plain text → ProseMirror JSON, one paragraph per line (canned messages and the mobile app, which writes plain
 * text). `mentions` turns the "@handle" of people picked from the suggestions into mention nodes.
 */
export function textToDoc(text: string, mentions: MentionPick[] = []): Doc {
  return { type: "doc", content: text.split("\n").map((line) => ({ type: "paragraph", content: lineNodes(line, mentions) })) };
}

// Mentions read back as "@handle".
const textOf = (node: RichNode): string =>
  node.type === "text"
    ? (node.text ?? "")
    : node.type === "mention"
      ? `@${String(node.attrs?.label ?? "")}`
      : node.type === "hardBreak"
        ? "\n"
        : node.type === "linkCard"
          ? [node.attrs?.title, node.attrs?.description].filter((value): value is string => typeof value === "string" && !!value.trim()).join("\n") || String(node.attrs?.url ?? "")
        : (node.content ?? []).map(textOf).join(node.type === "bulletList" || node.type === "orderedList" ? "\n" : "");

/** ProseMirror JSON → plain text, one line per top-level block. */
export const docToText = (doc: { content?: unknown[] }) => ((doc.content ?? []) as RichNode[]).map(textOf).join("\n");

const MEDIA = new Set(["image", "file", "embed", "linkCard", "mention"]);

/** Nothing to send: no text and no image, file, video, link preview or mention. */
export function isEmptyDoc(doc: { content?: unknown[] } | null | undefined): boolean {
  const has = (n: RichNode): boolean => (n.type === "text" ? !!n.text?.trim() : MEDIA.has(n.type ?? "") || (n.content ?? []).some(has));
  return !((doc?.content ?? []) as RichNode[]).some(has);
}
