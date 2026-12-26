/**
 * Rich text is ProseMirror JSON (the TipTap editor on the web, a plain-text conversion on mobile). This file is the
 * allowlist every app and the API agree on: the node and mark types, their attributes, and the URL rules. The API
 * checks incoming documents against it (`validateRichText` in core); the renderers show only what it allows.
 */

/** Largest document, as serialized JSON characters. */
export const RICH_TEXT_MAX_CHARS = 200_000;
/** Most nodes (text runs included) in one document. */
export const RICH_TEXT_MAX_NODES = 10_000;
/** Deepest nesting (lists in quotes in lists…). */
export const RICH_TEXT_MAX_DEPTH = 16;

/**
 * How an attribute is checked. `drop`: accepted from editors but not stored (link target and rel: the renderers set
 * their own). `href`: http(s), mailto, or a same-origin path. `src`: http(s) or a same-origin path (imported copies are
 * stored as `/files/…`, so they survive a change of host). `embed`: a link one of the embed providers can play.
 * `mention`: an actor id or a group (everyone, all, space).
 */
export type AttrRule =
  | { kind: "string"; max: number }
  | { kind: "int"; min: number; max: number }
  | { kind: "href" | "src" | "embed" | "mention" | "drop" };

export type NodeRule = { attrs?: Record<string, AttrRule>; required?: string[]; leaf?: boolean };

const str = (max: number): AttrRule => ({ kind: "string", max });
const int = (min: number, max: number): AttrRule => ({ kind: "int", min, max });
const drop: AttrRule = { kind: "drop" };

export const RICH_TEXT_NODES: Record<string, NodeRule> = {
  doc: {},
  paragraph: {},
  heading: { attrs: { level: int(1, 6) } },
  blockquote: {},
  bulletList: {},
  orderedList: { attrs: { start: int(0, 100_000), type: drop } },
  listItem: {},
  codeBlock: { attrs: { language: str(32) } },
  horizontalRule: { leaf: true },
  hardBreak: { leaf: true },
  text: { leaf: true },
  mention: { attrs: { id: { kind: "mention" }, label: str(100), mentionSuggestionChar: drop }, required: ["id"], leaf: true },
  /** An uploaded (or imported) image. */
  image: { attrs: { src: { kind: "src" }, alt: str(300), title: str(300), width: drop, height: drop }, required: ["src"], leaf: true },
  /** An uploaded file, shown as a download chip. */
  file: { attrs: { url: { kind: "src" }, name: str(300), size: int(0, 10 * 1024 ** 3), contentType: str(120) }, required: ["url", "name"], leaf: true },
  /** A video from an allowed provider (see `embedSrc`), played in its own player. */
  embed: { attrs: { url: { kind: "embed" } }, required: ["url"], leaf: true },
  /** An imported link preview, kept as a card when the destination has no supported player. */
  linkCard: {
    attrs: { url: { kind: "href" }, title: str(300), description: str(500), image: { kind: "src" }, siteName: str(100) },
    required: ["url"],
    leaf: true,
  },
};

export const RICH_TEXT_MARKS: Record<string, NodeRule> = {
  bold: {},
  italic: {},
  strike: {},
  code: {},
  link: { attrs: { href: { kind: "href" }, title: str(300), target: drop, rel: drop, class: drop }, required: ["href"] },
};

/** Group mentions: not actors, they notify a whole room or space (chat). */
export const GROUP_MENTION_IDS = ["everyone", "all", "space"] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isMentionId = (id: unknown) => typeof id === "string" && (UUID.test(id) || (GROUP_MENTION_IDS as readonly string[]).includes(id));

function parse(url: unknown) {
  if (typeof url !== "string" || url.length > 2048) return null;
  try {
    return new URL(url.trim());
  } catch {
    return null;
  }
}

/** A single-slash same-origin path (`/files/…`, `/posts/…`): no `//`, backslash or control characters, 2048 characters at most. */
function samePath(path: string): string | null {
  return path.length <= 2048 && !path.startsWith("//") && !/[\\\u0000-\u001f\u007f-\u009f]/.test(path) ? path : null;
}

/** A safe link target: http(s), mailto, or a single-slash same-origin path. */
export function safeHref(href: unknown): string | null {
  if (typeof href === "string" && href.startsWith("/")) return samePath(href);
  const u = parse(href);
  return u && (u.protocol === "http:" || u.protocol === "https:" || u.protocol === "mailto:") ? u.href : null;
}

/** An image or file address that is safe to render: http(s), or a single-slash same-origin path (as `safeHref`). */
export function safeSrc(src: unknown): string | null {
  if (typeof src === "string" && src.startsWith("/")) return samePath(src);
  const u = parse(src);
  return u && (u.protocol === "http:" || u.protocol === "https:") ? u.href : null;
}

/**
 * An address `safeSrc` allows, absolute: a same-origin path is resolved against `base` (the origin the files are
 * served from, path prefix kept), for clients and messages that are not on that origin (the mobile app, email).
 * Null when either is unusable.
 */
export function absoluteSrc(src: unknown, base: string): string | null {
  const safe = safeSrc(src);
  if (!safe || !safe.startsWith("/")) return safe;
  const b = parse(base);
  if (!b || (b.protocol !== "http:" && b.protocol !== "https:") || b.username || b.password) return null;
  return new URL(`${b.pathname.replace(/\/+$/, "")}${safe}`, b.origin).href;
}

/**
 * What `bodyText`, the stored plain-text projection, holds where the document has an uploaded image, so a post of only
 * images is not empty. A fixed English token: the text is stored once for every reader.
 */
export const IMAGE_MARKER = "[Image]";

/**
 * `bodyText` as a preview or a title shows it, without what stands in it for attachments: an image and an embedded
 * video (its link) are not words; a file is called by its name. Empty when there are no words at all.
 */
export const previewText = (bodyText: string): string =>
  bodyText
    .replaceAll(`${IMAGE_MARKER}\n`, "")
    .replaceAll(IMAGE_MARKER, "")
    .replace(/^\[Video\] https?:\S*$\n?/gm, "")
    .replace(/^\[File\] ?/gm, "")
    .trim();

/** The providers whose players may be embedded (the iframe allowlist). */
export const EMBED_PROVIDERS = ["YouTube", "Vimeo", "Bilibili", "Loom"] as const;

/**
 * The player URL for a video link from an allowed provider, or null. Only these player URLs are ever put in an
 * iframe, whatever the stored link says.
 */
export function embedSrc(url: unknown): string | null {
  const u = parse(url);
  if (!u || (u.protocol !== "https:" && u.protocol !== "http:")) return null;
  const host = u.hostname.replace(/^(www|m)\./, "");
  const id = (re: RegExp, s: string) => s.match(re)?.[1] ?? null;
  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const v = u.pathname === "/watch" ? u.searchParams.get("v") : id(/^\/(?:embed|shorts|live)\/([\w-]{6,20})/, u.pathname);
    return v && /^[\w-]{6,20}$/.test(v) ? `https://www.youtube-nocookie.com/embed/${v}` : null;
  }
  if (host === "youtu.be") {
    const v = id(/^\/([\w-]{6,20})$/, u.pathname);
    return v ? `https://www.youtube-nocookie.com/embed/${v}` : null;
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const v = id(/^\/(?:video\/)?(\d{3,12})$/, u.pathname);
    return v ? `https://player.vimeo.com/video/${v}` : null;
  }
  if (host === "bilibili.com" || host === "player.bilibili.com") {
    const v = id(/^\/video\/(BV[0-9A-Za-z]{8,12})\/?$/, u.pathname) ?? (u.pathname === "/player.html" ? u.searchParams.get("bvid") : null);
    return v && /^BV[0-9A-Za-z]{8,12}$/.test(v) ? `https://player.bilibili.com/player.html?bvid=${v}&autoplay=0` : null;
  }
  if (host === "loom.com") {
    const v = id(/^\/(?:share|embed)\/([0-9a-f]{16,40})$/, u.pathname);
    return v ? `https://www.loom.com/embed/${v}` : null;
  }
  return null;
}

export type RichNode = { type?: string; text?: string; content?: RichNode[]; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[] };

/** A node as plain text. Mentions read back as "@handle". */
export const nodeText = (node: RichNode): string =>
  node.type === "text"
    ? (node.text ?? "")
    : node.type === "mention"
      ? `@${String(node.attrs?.label ?? "")}`
      : node.type === "hardBreak"
        ? "\n"
        : node.type === "linkCard"
          ? [node.attrs?.title, node.attrs?.description].filter((value): value is string => typeof value === "string" && !!value.trim()).join("\n") || String(node.attrs?.url ?? "")
        : (node.content ?? []).map(nodeText).join(node.type === "bulletList" || node.type === "orderedList" ? "\n" : "");

const EXCERPT_CHARS = 280;
/** The blocks whose words are the post's own prose: not headings, code, images, files, videos or link cards. */
const PROSE = new Set(["paragraph", "blockquote", "bulletList", "orderedList", "listItem"]);

/**
 * The opening of a post as a feed shows it: the text of its paragraphs, quotes and lists, joined by spaces and cut at
 * a word. A heading would read as part of the next sentence, so it is left out. `cut` says that prose was left off, so
 * the card can offer the rest.
 */
export function postExcerpt(doc: { content?: unknown[] } | null | undefined): { text: string; cut: boolean } {
  const lines: string[] = [];
  const walk = (node: RichNode) => {
    if (!PROSE.has(node.type ?? "")) return;
    if (node.type === "paragraph") lines.push(nodeText(node));
    else node.content?.forEach(walk);
  };
  ((doc?.content ?? []) as RichNode[]).forEach(walk);
  return clipExcerpt(lines.join(" "));
}

/** Text as an excerpt: one line, at most 280 characters, cut at a word with an ellipsis; `cut` says text was left off. */
export function clipExcerpt(value: string): { text: string; cut: boolean } {
  const text = value.replace(/\s+/g, " ").trim();
  // By code point, so an emoji is never cut in half.
  const chars = Array.from(text);
  if (chars.length <= EXCERPT_CHARS) return { text, cut: false };
  const head = chars.slice(0, EXCERPT_CHARS + 1).join("");
  const space = head.lastIndexOf(" ");
  // Text without spaces near the limit (Chinese, a long address) is cut at the limit itself.
  const cut = space > head.length - 40 ? head.slice(0, space) : chars.slice(0, EXCERPT_CHARS).join("");
  // A sentence's own stop before the ellipsis reads as four dots.
  return { text: `${cut.replace(/[\s.,;:!?…。，、；：！？]+$/u, "")}…`, cut: true };
}
