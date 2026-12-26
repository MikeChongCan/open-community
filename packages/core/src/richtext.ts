import {
  embedSrc,
  IMAGE_MARKER,
  isMentionId,
  RICH_TEXT_MARKS,
  RICH_TEXT_MAX_CHARS,
  RICH_TEXT_MAX_DEPTH,
  RICH_TEXT_MAX_NODES,
  RICH_TEXT_NODES,
  safeHref,
  safeSrc,
  type AttrRule,
  type NodeRule,
} from "@terminus/contract/richtext";
import type { schema } from "@terminus/db";
import { DomainError } from "./context";

type RichText = typeof schema.posts.$inferSelect.body;
type Node = { type?: string; text?: string; content?: Node[]; attrs?: Record<string, unknown> };

const BLOCKS = new Set(["paragraph", "heading", "blockquote", "listItem", "codeBlock", "horizontalRule"]);

/** Plain-text projection of ProseMirror JSON, used for search, previews and notifications. */
export function toPlainText(doc: RichText): string {
  const out: string[] = [];
  const walk = (node: Node) => {
    if (node.type === "text" && node.text) out.push(node.text);
    if (node.type === "mention" && node.attrs?.label) out.push(`@${node.attrs.label}`);
    // Uploaded images and files (see uploads.ts) show as a marker, so a post or submission of only files is not empty.
    // The text is stored once for every reader, so the markers are fixed English tokens, not translated.
    if (node.type === "image") out.push(`${IMAGE_MARKER}\n`);
    if (node.type === "file") out.push(`[File] ${typeof node.attrs?.name === "string" ? node.attrs.name : ""}\n`);
    if (node.type === "embed") out.push(`[Video] ${typeof node.attrs?.url === "string" ? node.attrs.url : ""}\n`);
    if (node.type === "linkCard") {
      const previewText = [node.attrs?.title, node.attrs?.description].filter((value): value is string => typeof value === "string" && !!value.trim()).join("\n");
      out.push(`${previewText || (typeof node.attrs?.url === "string" ? node.attrs.url : "")}\n`);
    }
    if (node.type === "hardBreak") out.push("\n");
    node.content?.forEach(walk);
    if (node.type && BLOCKS.has(node.type)) out.push("\n");
  };
  (doc.content as Node[] | undefined)?.forEach(walk);
  return out.join("").replace(/\n+/g, "\n").trim();
}

const GROUP_IDS = new Set(["everyone", "all", "space"]);

const invalid = (what: string) => new DomainError("BAD_REQUEST", `Invalid rich text: ${what}`, "RICH_TEXT_INVALID", { detail: what });

/** Checks one attribute against its rule; returns the value to store (undefined: leave it out). */
function checkAttr(where: string, key: string, rule: AttrRule | undefined, value: unknown): unknown {
  if (!rule) throw invalid(`${where} has an unknown attribute "${key}"`);
  if (value === null || value === undefined || rule.kind === "drop") return undefined;
  switch (rule.kind) {
    case "string":
      if (typeof value !== "string" || value.length > rule.max) throw invalid(`${where}.${key} must be text of at most ${rule.max} characters`);
      return value;
    case "int":
      if (typeof value !== "number" || !Number.isInteger(value) || value < rule.min || value > rule.max) throw invalid(`${where}.${key} must be a whole number from ${rule.min} to ${rule.max}`);
      return value;
    case "href": {
      const href = safeHref(value);
      if (!href) throw new DomainError("BAD_REQUEST", `Invalid rich text: ${where}.${key} must be an http(s) or mailto link`, "RICH_TEXT_UNSAFE_LINK");
      return href;
    }
    case "src": {
      const src = safeSrc(value);
      if (!src) throw new DomainError("BAD_REQUEST", `Invalid rich text: ${where}.${key} must be an http(s) address or a same-origin path`, "RICH_TEXT_UNSAFE_LINK");
      return src;
    }
    case "embed":
      if (!embedSrc(value)) throw new DomainError("BAD_REQUEST", `Invalid rich text: ${where}.${key} is not a video link that can be embedded`, "RICH_TEXT_EMBED_NOT_ALLOWED");
      return String(value).trim();
    case "mention":
      if (!isMentionId(value)) throw invalid(`${where}.${key} must be an actor id`);
      return value;
  }
}

function checkAttrs(where: string, rule: NodeRule, attrs: unknown): Record<string, unknown> | undefined {
  if (attrs !== undefined && (typeof attrs !== "object" || attrs === null || Array.isArray(attrs))) throw invalid(`${where}.attrs must be an object`);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries((attrs ?? {}) as Record<string, unknown>)) {
    const kept = checkAttr(where, key, rule.attrs?.[key], value);
    if (kept !== undefined) out[key] = kept;
  }
  for (const key of rule.required ?? []) if (!(key in out)) throw invalid(`${where} needs "${key}"`);
  return Object.keys(out).length ? out : undefined;
}

/**
 * Checks a document against the allowlist (`RICH_TEXT_NODES` / `RICH_TEXT_MARKS` in @terminus/contract/richtext)
 * and returns the copy to store: unknown node or mark types and attributes are refused, as are unsafe links, images
 * and files that are not http(s), embeds from providers not on the list, and documents over
 * the size limits. Attributes editors add but nobody reads (link target and rel, empty values) are left out. Every
 * write path that stores rich text calls it: the apps, agents through the API and MCP, and imports.
 */
export function validateRichText<T extends RichText>(doc: T): T {
  if (!doc || typeof doc !== "object" || (doc as Node).type !== "doc") throw invalid('the root must be a "doc" node');
  if (JSON.stringify(doc).length > RICH_TEXT_MAX_CHARS) throw new DomainError("BAD_REQUEST", "Rich text is too long", "RICH_TEXT_TOO_LARGE");
  let count = 0;
  const walk = (node: unknown, depth: number, path: string): Node => {
    if (++count > RICH_TEXT_MAX_NODES) throw new DomainError("BAD_REQUEST", "Rich text is too long", "RICH_TEXT_TOO_LARGE");
    if (depth > RICH_TEXT_MAX_DEPTH) throw invalid("it is nested too deeply");
    if (!node || typeof node !== "object" || Array.isArray(node)) throw invalid(`${path} must be a node object`);
    const { type, attrs, content, text, marks, ...rest } = node as Node & { marks?: unknown };
    const rule = typeof type === "string" && Object.hasOwn(RICH_TEXT_NODES, type) ? RICH_TEXT_NODES[type]! : null;
    if (!rule) throw invalid(`${path} has an unknown node type "${String(type)}"`);
    if (Object.keys(rest).length) throw invalid(`${path} has an unknown field "${Object.keys(rest)[0]}"`);
    if ((type === "doc") !== (depth === 0)) throw invalid(`${path}: "doc" is only the root`);
    const out: Node & { marks?: unknown[] } = { type };
    const keptAttrs = checkAttrs(`${path}(${type})`, rule, attrs);
    if (keptAttrs) out.attrs = keptAttrs;
    if (type === "text") {
      if (typeof text !== "string") throw invalid(`${path}: a text node needs its text`);
      out.text = text;
    } else if (text !== undefined) throw invalid(`${path}: only text nodes have text`);
    if (marks !== undefined) {
      if (type !== "text" || !Array.isArray(marks) || marks.length > 8) throw invalid(`${path}: only text nodes have marks`);
      out.marks = marks.map((mark, i) => {
        const m = mark as { type?: unknown; attrs?: unknown };
        const markRule = typeof m?.type === "string" && Object.hasOwn(RICH_TEXT_MARKS, m.type) ? RICH_TEXT_MARKS[m.type]! : null;
        if (!markRule) throw invalid(`${path}.marks[${i}] has an unknown mark type "${String(m?.type)}"`);
        const markAttrs = checkAttrs(`${path}.marks[${i}](${m.type})`, markRule, m.attrs);
        return markAttrs ? { type: m.type, attrs: markAttrs } : { type: m.type };
      });
    }
    if (content !== undefined) {
      if (rule.leaf || !Array.isArray(content)) throw invalid(`${path}: ${rule.leaf ? `a ${type} node has no content` : "content must be a list"}`);
      // Empty text runs are dropped: ProseMirror refuses them when the document is opened in an editor.
      out.content = content.map((child, i) => walk(child, depth + 1, `${path}.content[${i}]`)).filter((n) => n.type !== "text" || n.text);
    }
    return out;
  };
  return walk(doc, 0, "doc") as T;
}

/** Actor ids mentioned in a document (group mentions such as @everyone are not actors). */
export function mentionedActorIds(doc: RichText): string[] {
  const ids = new Set<string>();
  const walk = (node: Node) => {
    if (node.type === "mention" && typeof node.attrs?.id === "string" && !GROUP_IDS.has(node.attrs.id)) ids.add(node.attrs.id);
    node.content?.forEach(walk);
  };
  (doc.content as Node[] | undefined)?.forEach(walk);
  return [...ids];
}

export function slugify(input: string): string {
  const base = input
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return base || "post";
}

export type GroupMention = "everyone" | "all" | "space";

/** Group mentions in a document: mention nodes with id everyone / all / space, or the same typed as text. */
export function groupMentions(doc: RichText): GroupMention[] {
  const found = new Set<GroupMention>();
  const walk = (node: Node) => {
    const id = node.type === "mention" ? node.attrs?.id : undefined;
    if (id === "everyone" || id === "all" || id === "space") found.add(id);
    if (node.type === "text" && node.text) {
      for (const m of node.text.matchAll(/(?:^|[^\p{L}\p{N}_])@(everyone|all|space)(?![\p{L}\p{N}_])/gu)) found.add(m[1] as GroupMention);
    }
    node.content?.forEach(walk);
  };
  (doc.content as Node[] | undefined)?.forEach(walk);
  return [...found];
}
