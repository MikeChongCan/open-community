import type { MentionPick, RichNode } from "@terminus/client";

/** The "@word" being typed: where it starts, where the replaced range ends, and what was typed after the "@". */
export type MentionToken = { start: number; end: number; query: string };

const BEFORE = /[\s\p{P}\p{Sc}]/u;
const STOP = /[\s@]/;

/**
 * The "@word" the cursor is in or right after, or null. The "@" must start the text or follow a space or punctuation
 * (so an email address is not a mention); the query is the text between "@" and the cursor, and the range to replace
 * also takes the rest of the word after the cursor. A range selection (start !== end) has no token.
 */
export function mentionTokenAt(text: string, cursor: number): MentionToken | null {
  const at = Math.max(0, Math.min(cursor, text.length));
  let i = at;
  while (i > 0 && !STOP.test(text[i - 1]!)) i--;
  if (i === 0 || text[i - 1] !== "@") return null;
  const start = i - 1;
  if (start > 0 && !BEFORE.test(text[start - 1]!)) return null;
  let end = at;
  while (end < text.length && !STOP.test(text[end]!)) end++;
  return { start, end, query: text.slice(start + 1, at) };
}

/** `text` with the token replaced by "@handle " (the trailing space is not doubled), and where the cursor goes. */
export function insertMention(text: string, token: MentionToken, handle: string): { text: string; cursor: number } {
  const tail = text.slice(token.end).replace(/^ /, "");
  const head = `${text.slice(0, token.start)}@${handle} `;
  return { text: head + tail, cursor: head.length };
}

/** The people already mentioned in a document, so editing it keeps them as mention nodes. */
export function docMentions(doc: { content?: unknown[] } | null | undefined): MentionPick[] {
  const found: MentionPick[] = [];
  const walk = (n: RichNode) => {
    if (n.type === "mention" && typeof n.attrs?.id === "string" && typeof n.attrs.label === "string" && !found.some((m) => m.id === n.attrs!.id)) {
      found.push({ id: n.attrs.id, label: n.attrs.label });
    }
    n.content?.forEach(walk);
  };
  ((doc?.content ?? []) as RichNode[]).forEach(walk);
  return found;
}

/**
 * Whether the phone can edit a document without losing anything: paragraphs of unformatted text, line breaks and
 * mentions. Anything richer (headings, lists, links, images) is edited on the web.
 */
export function isEditableDoc(doc: { content?: unknown[] } | null | undefined) {
  return ((doc?.content ?? []) as RichNode[]).every(
    (p) => p.type === "paragraph" && (p.content ?? []).every((n) => n.type === "hardBreak" || n.type === "mention" || (n.type === "text" && !n.marks?.length)),
  );
}

/**
 * A comment's pictures (top-level image nodes) and the document without them. The phone edits the text and the
 * picture list apart, so a comment with pictures is editable when what is left is plain.
 */
export function splitPictures(doc: { content?: unknown[] } | null | undefined) {
  const nodes = (doc?.content ?? []) as RichNode[];
  const pictures = nodes.filter((n) => n.type === "image" && typeof n.attrs?.src === "string");
  return { rest: { ...doc, content: nodes.filter((n) => !pictures.includes(n)) }, pictures };
}

/** Replies shown under a comment: the first two, the rest behind "View N more replies" (all of them once opened or highlighted). */
export const VISIBLE_REPLIES = 2;
export function collapseReplies<T extends { id: string }>(replies: T[], opened: boolean, highlightId?: string) {
  const open = opened || replies.length <= VISIBLE_REPLIES || replies.slice(VISIBLE_REPLIES).some((r) => r.id === highlightId);
  return { shown: open ? replies : replies.slice(0, VISIBLE_REPLIES), hidden: open ? 0 : replies.length - VISIBLE_REPLIES };
}
