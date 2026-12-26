import { safeHref, safeSrc, type RichNode } from "@terminus/client";

/**
 * The phone's rich-text editor is a native WYSIWYG input (react-native-enriched-html) that reads and writes a small
 * HTML dialect. The post document (ProseMirror JSON, the schema the web's TipTap editor writes and
 * `validateRichText` checks) is converted to that HTML to load the editor, and the editor's HTML back to a document.
 *
 *   <p> <h1>…<h6> <br> (empty line)   <ul><li> <ol><li>   <blockquote><p>   <b> <i> <s> <code> <a href>
 *   <mention indicator="@" text="@handle" id="…">   a person
 *   <img src="file://…" width height>              a photo (a local copy; see `EditorImages`)
 *   <mention indicator="¶" block="3" text="📎 …">  anything the editor cannot show as itself: files, videos, link
 *                                                    cards, code blocks, rules, nested lists… kept whole in `blocks`
 *                                                    and put back untouched, an atomic chip in the text meanwhile.
 *
 * Losslessness: every top-level node of the loaded document is remembered with the nodes its HTML reads back as. A
 * run of the editor's blocks that still reads back the same is replaced by the original node, so whatever the editor
 * cannot express (a line break inside a paragraph, a list's start number, a link title, mark order, an image's alt
 * text) survives untouched as long as that block was not edited.
 */

/** The indicator of attachment chips: a character hardly anyone types (typing it opens nothing; see rich-editor.ts). */
export const BLOCK_INDICATOR = "¶";
export const MENTION_INDICATOR = "@";

type Mark = { type: string; attrs?: Record<string, unknown> };
/** A photo in the editor: its local file, its size there, and the image node it stands for. */
export type EditorImage = { uri: string; width: number; height: number; node: RichNode };
/** The photos the editor shows, by the address they have in the document (`src`). */
export type EditorImages = Record<string, { uri: string; width: number; height: number }>;
export type Memo = { node: RichNode; reads: string; count: number };
export type EditorDoc = {
  html: string;
  /** Attachment chips: id → the node. */
  blocks: Record<string, RichNode>;
  /** Photos: local uri → the image node. */
  images: Record<string, RichNode>;
  /** The loaded document's top-level nodes, for putting back what was not edited. */
  memo: Memo[];
};
export type Doc = { type: "doc"; content: RichNode[] };

const MARK_ORDER = ["link", "bold", "italic", "strike", "code"];
const TAG: Record<string, string> = { bold: "b", italic: "i", strike: "s", code: "code" };
const ICONS: Record<string, string> = {
  image: "🖼",
  file: "📎",
  embed: "▶︎",
  linkCard: "🔗",
  codeBlock: "{ }",
  horizontalRule: "—",
  bulletList: "≡",
  orderedList: "≡",
  blockquote: "❝",
  heading: "",
};

/**
 * The words on attachment chips by kind (`list` for both list kinds, `other` for anything else), in the app's language.
 * The editor hook passes them in (components/rich-editor.ts) so this module stays free of the translation macros.
 */
export type ChipLabels = Partial<Record<"image" | "file" | "embed" | "linkCard" | "codeBlock" | "horizontalRule" | "list" | "blockquote" | "heading" | "other", string>>;

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, "&quot;");
/** Chip and mention labels go into attributes the native side does not escape: keep them free of markup. */
const plainLabel = (s: string) => s.replace(/["<>&\n]/g, " ").trim();

/** What an attachment chip says. */
export function blockLabel(node: RichNode, labels: ChipLabels = {}): string {
  const a = node.attrs ?? {};
  const name = (v: unknown) => (typeof v === "string" && v.trim() ? ` ${v.trim().slice(0, 40)}` : "");
  const type = node.type ?? "";
  const known = type in ICONS;
  const key = (type === "bulletList" || type === "orderedList" ? "list" : known ? type : "other") as keyof ChipLabels;
  const word = labels[key] ?? labels.other ?? type;
  const icon = known ? ICONS[type] : "◻︎";
  const base = icon ? `${icon} ${word}` : word;
  const more = node.type === "file" ? name(a.name) : node.type === "linkCard" ? name(a.title) || name(a.url) : node.type === "image" ? name(a.alt) : "";
  return plainLabel(`${base}${more}`);
}

// ───────────────────────────── document → HTML ─────────────────────────────

type Ctx = { blocks: Record<string, RichNode>; images: Record<string, RichNode>; photos: EditorImages; labels: ChipLabels; next: number };

function chip(node: RichNode, ctx: Ctx): string {
  const id = String(ctx.next++);
  ctx.blocks[id] = clone(node);
  const label = blockLabel(node, ctx.labels);
  return `<mention text="${label}" indicator="${BLOCK_INDICATOR}" block="${id}">${escapeText(label)}</mention>`;
}

function imageHtml(node: RichNode, ctx: Ctx): string {
  const src = typeof node.attrs?.src === "string" ? node.attrs.src : "";
  const photo = ctx.photos[src];
  if (!photo || /["<>\s]/.test(photo.uri)) return chip(node, ctx);
  ctx.images[photo.uri] = clone(node);
  return `<img src="${photo.uri}" width="${Math.round(photo.width)}" height="${Math.round(photo.height)}"/>`;
}

const cleanMarks = (marks: Mark[] | undefined) =>
  (marks ?? []).filter((m) => MARK_ORDER.includes(m.type) && (m.type !== "link" || safeHref(m.attrs?.href) !== null)).sort((a, b) => MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type));

function wrap(inner: string, marks: Mark[] | undefined): string {
  let out = inner;
  for (const m of [...cleanMarks(marks)].reverse()) {
    out = m.type === "link" ? `<a href="${escapeAttr(String(m.attrs?.href))}">${out}</a>` : `<${TAG[m.type]}>${out}</${TAG[m.type]}>`;
  }
  return out;
}

/** Inline nodes as lines of HTML (a hard break starts a new line). */
function inlineLines(nodes: RichNode[] | undefined, ctx: Ctx): string[] {
  const lines = [""];
  for (const n of nodes ?? []) {
    if (n.type === "text") lines[lines.length - 1] += wrap(escapeText(n.text ?? ""), n.marks);
    else if (n.type === "hardBreak") lines.push("");
    else if (n.type === "mention") {
      const label = plainLabel(String(n.attrs?.label ?? ""));
      const id = typeof n.attrs?.id === "string" ? n.attrs.id : "";
      lines[lines.length - 1] += wrap(`<mention text="@${label}" indicator="${MENTION_INDICATOR}" id="${escapeAttr(id)}">@${escapeText(label)}</mention>`, n.marks);
    } else if (n.type === "image") lines[lines.length - 1] += imageHtml(n, ctx);
    else lines[lines.length - 1] += chip(n, ctx);
  }
  return lines;
}

const INLINE = new Set(["text", "mention", "hardBreak", "image"]);
const isInline = (nodes: RichNode[] | undefined) => (nodes ?? []).every((n) => INLINE.has(n.type ?? ""));
const hasBreak = (nodes: RichNode[] | undefined) => (nodes ?? []).some((n) => n.type === "hardBreak");
const para = (line: string, tag = "p") => (line ? `<${tag}>${line}</${tag}>` : "<br>");

function blockHtml(n: RichNode, ctx: Ctx): string[] {
  if (n.type === "paragraph" && isInline(n.content)) return inlineLines(n.content, ctx).map((l) => para(l));
  if (n.type === "heading" && isInline(n.content) && !hasBreak(n.content)) {
    const level = Math.min(6, Math.max(1, Number(n.attrs?.level) || 1));
    return [`<h${level}>${inlineLines(n.content, ctx)[0]}</h${level}>`];
  }
  if (n.type === "blockquote" && (n.content ?? []).length > 0 && (n.content ?? []).every((p) => p.type === "paragraph" && isInline(p.content))) {
    const lines = (n.content ?? []).flatMap((p) => inlineLines(p.content, ctx));
    return [`<blockquote>${lines.map((l) => para(l)).join("")}</blockquote>`];
  }
  if ((n.type === "bulletList" || n.type === "orderedList") && (n.content ?? []).length > 0) {
    const simple = (n.content ?? []).every((item) => {
      const kids = item.content ?? [];
      return item.type === "listItem" && kids.length === 1 && kids[0]!.type === "paragraph" && isInline(kids[0]!.content) && !hasBreak(kids[0]!.content);
    });
    if (simple) {
      const tag = n.type === "bulletList" ? "ul" : "ol";
      const items = (n.content ?? []).map((item) => `<li>${inlineLines(item.content![0]!.content, ctx)[0]}</li>`);
      return [`<${tag}>${items.join("")}</${tag}>`];
    }
  }
  return [`<p>${n.type === "image" ? imageHtml(n, ctx) : chip(n, ctx)}</p>`];
}

/**
 * A post document as editor HTML. `photos` gives the local copy of each image (by its `src`); an image without one
 * becomes an attachment chip, labelled with `labels`.
 */
export function docToEditor(doc: { content?: unknown[] } | null | undefined, photos: EditorImages = {}, labels: ChipLabels = {}): EditorDoc {
  const ctx: Ctx = { blocks: {}, images: {}, photos, labels, next: 1 };
  const memo: Memo[] = [];
  const parts: string[] = [];
  for (const n of (doc?.content ?? []) as RichNode[]) {
    const html = blockHtml(n, ctx);
    parts.push(...html);
    const reads = readHtml(`<html>${html.join("")}</html>`, ctx);
    memo.push({ node: clone(n), reads: JSON.stringify(reads), count: reads.length });
  }
  return { html: `<html>${parts.join("\n")}</html>`, blocks: ctx.blocks, images: ctx.images, memo };
}

// ───────────────────────────── HTML → document ─────────────────────────────

type El = { tag: string; attrs: Record<string, string>; children: (El | string)[] };
const VOID = new Set(["br", "img", "hr", "meta", "input"]);

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** Entities decoded leniently: what is not a known entity stays as written (the native side does not escape attributes). */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    }
    return NAMED[e.toLowerCase()] ?? all;
  });
}

/** A forgiving HTML reader for the editor's output: tags, attributes, text; unclosed tags close with their parent. */
export function parseHtml(html: string): El {
  const root: El = { tag: "root", attrs: {}, children: [] };
  const stack: El[] = [root];
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|<!--[\s\S]*?-->|([^<]+|<)/g;
  for (const m of html.matchAll(re)) {
    const top = stack[stack.length - 1]!;
    if (m[4] !== undefined) {
      top.children.push(decodeEntities(m[4]));
      continue;
    }
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    if (m[1]) {
      const at = stack.map((e) => e.tag).lastIndexOf(tag);
      if (at > 0) stack.length = at;
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of (m[3] ?? "").matchAll(/([^\s=/"']+)(?:\s*=\s*("([^"]*)"|'([^']*)'|[^\s"'>]+))?/g)) {
      attrs[a[1]!.toLowerCase()] = decodeEntities(a[3] ?? a[4] ?? a[2] ?? "");
    }
    const el: El = { tag, attrs, children: [] };
    top.children.push(el);
    if (!VOID.has(tag) && !(m[3] ?? "").trim().endsWith("/")) stack.push(el);
  }
  return root;
}

type ReadCtx = { blocks: Record<string, RichNode>; images: Record<string, RichNode> };
type Seg = { inline: RichNode[] } | { block: RichNode };

const markOf = (tag: string, attrs: Record<string, string>): Mark | null | undefined => {
  if (tag === "b" || tag === "strong") return { type: "bold" };
  if (tag === "i" || tag === "em") return { type: "italic" };
  if (tag === "s" || tag === "del" || tag === "strike") return { type: "strike" };
  if (tag === "code") return { type: "code" };
  if (tag === "a") {
    const href = safeHref(attrs.href?.trim());
    return href ? { type: "link", attrs: { href: attrs.href!.trim() } } : null;
  }
  return undefined;
};

function pushText(out: RichNode[], text: string, marks: Mark[]) {
  const clean = text.replace(/\u200B/g, "").replace(/\uFFFC/g, "");
  if (!clean) return;
  const sorted = [...marks].sort((a, b) => MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type));
  const last = out[out.length - 1];
  if (last?.type === "text" && JSON.stringify(last.marks ?? []) === JSON.stringify(sorted)) last.text += clean;
  else out.push(sorted.length ? { type: "text", text: clean, marks: sorted.map((m) => clone(m)) } : { type: "text", text: clean });
}

/** Inline HTML as segments: runs of inline nodes, and the block-level nodes (photos, chips) that interrupt them. */
function readInline(children: (El | string)[], ctx: ReadCtx): Seg[] {
  const segs: Seg[] = [{ inline: [] }];
  const cur = () => (segs[segs.length - 1] as { inline: RichNode[] }).inline;
  const block = (node: RichNode) => segs.push({ block: node }, { inline: [] });
  const walk = (nodes: (El | string)[], marks: Mark[]) => {
    for (const c of nodes) {
      if (typeof c === "string") {
        pushText(cur(), c, marks);
        continue;
      }
      if (c.tag === "mention") {
        if (c.attrs.block !== undefined) {
          const node = ctx.blocks[c.attrs.block];
          if (node) block(clone(node));
          continue;
        }
        const id = c.attrs.id;
        const label = (c.attrs.text ?? textOf(c)).replace(/^@/, "");
        if (id) {
          const node: RichNode = { type: "mention", attrs: { id, label } };
          const kept = marks.filter((m) => m.type !== "link" && m.type !== "code");
          if (kept.length) node.marks = [...kept].sort((a, b) => MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type)).map((m) => clone(m));
          cur().push(node);
        } else pushText(cur(), textOf(c), marks);
        continue;
      }
      if (c.tag === "img") {
        const src = c.attrs.src ?? "";
        const known = ctx.images[src];
        if (known) block(clone(known));
        else if (safeSrc(src)) block({ type: "image", attrs: { src } });
        continue;
      }
      if (c.tag === "br") {
        cur().push({ type: "hardBreak" });
        continue;
      }
      const mark = markOf(c.tag, c.attrs);
      walk(c.children, mark && !marks.some((m) => m.type === mark.type) ? [...marks, mark] : marks);
    }
  };
  walk(children, []);
  // A line of nothing but spaces is an empty line (Android writes an empty list item as a space).
  const blank = (nodes: RichNode[]) => nodes.every((n) => n.type === "text" && !n.text?.trim());
  return segs.filter((s) => !("inline" in s) || (s.inline.length > 0 && !blank(s.inline)));
}

const textOf = (el: El | string): string => (typeof el === "string" ? el : el.children.map(textOf).join(""));
const HEADING = /^h([1-6])$/;

/** The editor's HTML as document nodes, without putting anything back from a memo. */
function readHtml(html: string, ctx: ReadCtx): RichNode[] {
  const root = parseHtml(html);
  const body = root.children.find((c): c is El => typeof c !== "string" && c.tag === "html") ?? root;
  const out: RichNode[] = [];
  /** A line of inline HTML as `make(inline)` blocks, with photos and chips between them. */
  const line = (children: (El | string)[], make: (inline: RichNode[]) => RichNode, emptyToo: boolean) => {
    const segs = readInline(children, ctx);
    if (segs.length === 0 && emptyToo) out.push(make([]));
    for (const s of segs) out.push("block" in s ? s.block : make(s.inline));
  };
  const paragraph = (inline: RichNode[]): RichNode => (inline.length ? { type: "paragraph", content: inline } : { type: "paragraph" });
  for (const c of body.children) {
    if (typeof c === "string") {
      if (c.trim()) line([c], paragraph, false);
      continue;
    }
    const h = HEADING.exec(c.tag);
    if (h) line(c.children, (inline) => ({ type: "heading", attrs: { level: Number(h[1]) }, ...(inline.length ? { content: inline } : {}) }), true);
    else if (c.tag === "br") out.push({ type: "paragraph" });
    else if (c.tag === "ul" || c.tag === "ol") {
      const type = c.tag === "ul" ? "bulletList" : "orderedList";
      let list: RichNode | null = null;
      for (const li of c.children) {
        if (typeof li === "string" || li.tag !== "li") continue;
        const segs = readInline(li.children, ctx);
        if (segs.length === 0) segs.push({ inline: [] });
        for (const s of segs) {
          if ("block" in s) {
            out.push(s.block);
            list = null;
            continue;
          }
          if (!list) {
            list = type === "orderedList" ? { type, attrs: { start: 1 }, content: [] } : { type, content: [] };
            out.push(list);
          }
          list.content!.push({ type: "listItem", content: [paragraph(s.inline)] });
        }
      }
    } else if (c.tag === "blockquote") {
      let quote: RichNode | null = null;
      for (const p of c.children) {
        if (typeof p === "string" && !p.trim()) continue;
        const segs = typeof p === "string" ? readInline([p], ctx) : p.tag === "br" ? [] : readInline(p.children, ctx);
        if (segs.length === 0) segs.push({ inline: [] });
        for (const s of segs) {
          if ("block" in s) {
            out.push(s.block);
            quote = null;
            continue;
          }
          if (!quote) {
            quote = { type: "blockquote", content: [] };
            out.push(quote);
          }
          quote.content!.push(paragraph(s.inline));
        }
      }
    } else if (c.tag === "codeblock" || c.tag === "pre") {
      const lines = c.children.filter((p) => typeof p !== "string" || p.trim()).map((p) => (typeof p === "string" ? p : p.tag === "br" ? "" : textOf(p)));
      const text = lines.join("\n").replace(/\u200B/g, "");
      out.push(text ? { type: "codeBlock", content: [{ type: "text", text }] } : { type: "codeBlock" });
    } else line(c.children, paragraph, true);
  }
  // An empty list item is not content (Return on one is meant to end the list; Android keeps it, iOS adds another):
  // drop empty items, and a list left with none. An empty quote line is only dropped at the end.
  for (let i = out.length - 1; i >= 0; i--) {
    const n = out[i]!;
    if (n.type === "bulletList" || n.type === "orderedList") {
      n.content = (n.content ?? []).filter((item) => !isEmptyPara(item.content?.[0] ?? {}));
      if (!n.content.length) out.splice(i, 1);
    } else if (n.type === "blockquote") {
      while ((n.content?.length ?? 0) > 1 && isEmptyPara(n.content![n.content!.length - 1]!)) n.content!.pop();
    }
  }
  return out;
}

/** Whether the caret sits on an empty line of the editor's plain text (zero-width characters do not count). */
export function caretOnEmptyLine(text: string, caret: number): boolean {
  const clean = (s: string) => s.replace(/[\u200B\uFFFC\s]/g, "");
  const before = text.slice(0, caret);
  const after = text.slice(caret);
  return !clean(before.slice(before.lastIndexOf("\n") + 1)) && !clean(after.split("\n")[0] ?? "");
}

/**
 * Return on an empty last list item, as the native input leaves it (another empty item): the list without its empty
 * items, then a blank line to type on. Null when the document does not end in such a list (nothing to tidy).
 */
export function endListAtEnd(html: string, tail = "<br>"): string | null {
  const m = /^([\s\S]*<\/(?:ul|ol)>)\s*<\/html>\s*$/.exec(html);
  if (!m || !/<li>[\s\u200B]*<\/li>\s*<\/(?:ul|ol)>\s*<\/html>\s*$/.test(html)) return null;
  const tidy = m[1]!.replace(/<li>[\s\u200B]*<\/li>\s*/g, "").replace(/\s*<(ul|ol)>\s*<\/\1>/g, "");
  return `${tidy}\n${tail}\n</html>`;
}

const isEmptyPara = (n: RichNode) => n.type === "paragraph" && !n.content?.length;

/**
 * The editor's HTML as a post document. Runs of blocks that read back as a loaded node did are that node again
 * (see the memo above); empty lines at the start and the end are left out.
 */
export function editorToDoc(html: string, editor: Pick<EditorDoc, "blocks" | "images" | "memo"> = { blocks: {}, images: {}, memo: [] }): Doc {
  const read = readHtml(html, editor);
  const keys = read.map((n) => JSON.stringify(n));
  const content: RichNode[] = [];
  const kept = new Set<RichNode>();
  let from = 0;
  for (let i = 0; i < read.length; ) {
    let hit: Memo | undefined;
    // The loaded nodes in order first (the usual case), then any of them (moved text).
    for (const list of [editor.memo.slice(from), editor.memo]) {
      hit = list.find((m) => m.count > 0 && i + m.count <= read.length && `[${keys.slice(i, i + m.count).join(",")}]` === m.reads);
      if (hit) break;
    }
    if (hit) {
      const node = clone(hit.node);
      kept.add(node);
      content.push(node);
      from = editor.memo.indexOf(hit) + 1;
      i += hit.count;
    } else content.push(read[i++]!);
  }
  while (content.length && isEmptyPara(content[0]!) && !kept.has(content[0]!)) content.shift();
  while (content.length && isEmptyPara(content[content.length - 1]!) && !kept.has(content[content.length - 1]!)) content.pop();
  return { type: "doc", content };
}

/** The `src` of every image in a document (to fetch local copies before it is loaded into the editor). */
export function docImageSources(doc: { content?: unknown[] } | null | undefined): string[] {
  const found: string[] = [];
  const walk = (n: RichNode) => {
    if (n.type === "image" && typeof n.attrs?.src === "string" && !found.includes(n.attrs.src)) found.push(n.attrs.src);
    n.content?.forEach(walk);
  };
  ((doc?.content ?? []) as RichNode[]).forEach(walk);
  return found;
}

/** Whether a document has anything in it worth posting. */
export function docHasContent(doc: Doc): boolean {
  const has = (n: RichNode): boolean => (n.type === "text" ? !!n.text?.trim() : n.type === "paragraph" || n.type === "heading" || n.type === "blockquote" || n.type === "bulletList" || n.type === "orderedList" || n.type === "listItem" ? (n.content ?? []).some(has) : n.type !== "hardBreak");
  return doc.content.some(has);
}
