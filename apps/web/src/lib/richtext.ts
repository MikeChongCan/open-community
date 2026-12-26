import { safeHref, safeSrc } from "@terminus/client";

export { docToText, EMPTY_DOC, isEmptyDoc, textToDoc, type Doc, type RichNode } from "@terminus/client";
import type { Doc, RichNode } from "@terminus/client";

/**
 * The document to send: links the API would refuse (unsafe hrefs pasted from elsewhere) become plain text, and empty
 * paragraphs at the start and end are left out.
 */
export function cleanDoc(doc: Doc): Doc {
  const clean = (n: RichNode): RichNode => {
    const marks = n.marks?.filter((m) => m.type !== "link" || safeHref(m.attrs?.href));
    return { ...n, ...(n.marks ? { marks: marks?.length ? marks : undefined } : {}), ...(n.content ? { content: n.content.map(clean) } : {}) };
  };
  const blank = (n: RichNode) => n.type === "paragraph" && !(n.content ?? []).some((c) => c.type !== "text" || c.text?.trim());
  const nodes = ((doc.content ?? []) as RichNode[]).map(clean);
  while (nodes.length && blank(nodes[0]!)) nodes.shift();
  while (nodes.length && blank(nodes.at(-1)!)) nodes.pop();
  return { type: "doc", content: JSON.parse(JSON.stringify(nodes)) };
}

/** The first uploaded image of a document: what a preview shows in place of the words it is not. */
export function firstImageSrc(doc: { content?: unknown[] }): string | null {
  for (const node of (doc.content ?? []) as RichNode[]) {
    const src = node.type === "image" ? safeSrc(node.attrs?.src) : firstImageSrc(node);
    if (src) return src;
  }
  return null;
}
