import { docToText, type RichNode } from "@terminus/client";

/** Readable text, including paragraph breaks inside quotes and list items. */
export function plainDocText(doc: { content?: unknown[] } | null | undefined): string {
  const textOf = (node: RichNode): string =>
    node.type === "blockquote" || node.type === "bulletList" || node.type === "orderedList" || node.type === "listItem"
      ? (node.content ?? []).map(textOf).join("\n")
      : docToText({ content: [node] });
  return ((doc?.content ?? []) as RichNode[]).map(textOf).join("\n");
}

/**
 * Whether a document is plain text the phone can edit without losing anything: paragraphs of unformatted text and
 * line breaks only. Anything richer (headings, lists, links, images) is edited on the web.
 */
export function isPlainDoc(doc: { content?: unknown[] } | null | undefined) {
  return ((doc?.content ?? []) as RichNode[]).every(
    (p) => p.type === "paragraph" && (p.content ?? []).every((n) => n.type === "hardBreak" || (n.type === "text" && !n.marks?.length)),
  );
}
