/// <reference path="./jsdom.d.ts" />
import { LANDING_PLACEHOLDERS, LANDING_STYLESHEET_HOSTS, LANDING_VIDEO_HOSTS } from "@terminus/contract/landing";

/**
 * Sanitizing landing pages at save time. HTML goes through DOMPurify on a jsdom window: DOMPurify is maintained against
 * mutation-XSS with jsdom as its supported server DOM (lighter server DOMs are not safe with it), and the same DOM is used
 * to pull the head fields out of a full document and to collect the Tailwind classes the page uses. CSS is checked by the
 * rules below; the page is also served with a CSP that runs no script at all, so what gets through cannot execute.
 */

export type SanitizedLanding = {
  /** Body content (placeholders normalized to `{{name}}`). */
  html: string;
  /** CSS: allowlisted @imports first, then the page's <style> blocks, then compiled Tailwind utilities. */
  styles: string;
  title: string | null;
  description: string | null;
  ogImageUrl: string | null;
  /** What was removed or changed, in English, one line per kind (with a count when it happened more than once). */
  warnings: string[];
};

const KNOWN_PLACEHOLDERS = new Set(Object.keys(LANDING_PLACEHOLDERS).map((p) => p.slice(2, -2)));
/** A URL inside `url("…")`: no quote, backslash, angle bracket or whitespace can end the string or the style element. */
const cssUrl = (url: string) => url.replace(/["\\<>\s]/g, (c) => encodeURIComponent(c));
/** CSS emitted inside a <style> element cannot close it. */
const closeProof = (css: string) => css.replace(/<\/(style)/gi, "<\\/$1");

/** Placeholders that become markup: they only make sense as text content, never inside an attribute. */
const BLOCK_PLACEHOLDERS = new Set(["waitlist_form", "courses"]);
const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;

/** Scripts that load Tailwind in the browser: the v3 Play CDN and the v4 browser build. */
const TAILWIND_CDN = /(?:^|\/\/)cdn\.tailwindcss\.com(?:[/?#]|$)|@tailwindcss\/browser/i;

class Warnings {
  private counts = new Map<string, number>();
  add(message: string) {
    this.counts.set(message, (this.counts.get(message) ?? 0) + 1);
  }
  list() {
    return [...this.counts].map(([message, n]) => (n > 1 ? `${message} (${n} times)` : message));
  }
}

const hostOf = (url: string) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? u.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
};
const describeHost = (url: string) => {
  try {
    return new URL(url).host || url.slice(0, 80);
  } catch {
    return url.slice(0, 80);
  }
};

/** An https stylesheet on one of `LANDING_STYLESHEET_HOSTS`. Protocol-relative URLs count as https. */
export const isAllowedStylesheet = (href: string) => {
  const host = hostOf(href.startsWith("//") ? `https:${href}` : href);
  return !!host && (LANDING_STYLESHEET_HOSTS as readonly string[]).includes(host);
};
/** An https player URL on one of `LANDING_VIDEO_HOSTS`. */
export const isAllowedEmbed = (src: string) => {
  const host = hostOf(src.startsWith("//") ? `https:${src}` : src);
  return !!host && (LANDING_VIDEO_HOSTS as readonly string[]).includes(host);
};
/** A form action that stays on this site: none, or a same-origin path. */
const isSameSiteAction = (action: string | null) => !action || (action.startsWith("/") && !action.startsWith("//") && !action.startsWith("/\\"));
/** An image URL usable as og:image: absolute https, or one of our own files. */
export const isAllowedImageUrl = (url: string) => !!hostOf(url) || /^\/files\/[^\s"'<>]+$/.test(url);

const DANGEROUS_CSS: [RegExp, string, string][] = [
  [/expression\s*\(/gi, "invalid(", "Removed a CSS expression()"],
  [/(?:java|vb)script\s*:/gi, "invalid:", "Removed a javascript:/vbscript: URL from CSS"],
  [/-moz-binding/gi, "-invalid-binding", "Removed a CSS -moz-binding"],
  [/(^|[;{\s])behavior\s*:/gi, "$1invalid:", "Removed a CSS behavior property"],
];

/**
 * CSS from the page: `@import`s of allowlisted https stylesheets are returned separately (they must come first), any
 * other `@import` is dropped; script-like constructs are neutralized; `</style` cannot close our <style> element.
 */
function sanitizeCss(css: string, warnings: Warnings): { imports: string[]; css: string } {
  const imports: string[] = [];
  let out = css.replace(/@import\s+(?:url\(\s*)?(['"]?)([^'")\s;]+)\1\s*\)?([^;]*);?/gi, (_m, _q, href: string, rest: string) => {
    if (isAllowedStylesheet(href)) {
      const url = href.startsWith("//") ? `https:${href}` : href;
      imports.push(`@import url("${cssUrl(url)}")${rest.trim() ? ` ${rest.trim().replace(/[{}<>]/g, "")}` : ""};`);
    } else warnings.add(`Removed a CSS @import from a host that is not allowed (${describeHost(href)}); allowed: ${LANDING_STYLESHEET_HOSTS.join(", ")}`);
    return "";
  });
  for (const [pattern, replacement, message] of DANGEROUS_CSS) {
    out = out.replace(pattern, (...args) => {
      warnings.add(message);
      return replacement.replace("$1", typeof args[1] === "string" ? args[1] : "");
    });
  }
  return { imports, css: out.replace(/<\/(style)/gi, "<\\/$1").trim() };
}

/** Removes Tailwind directives that would load files or code (`@import`, `@plugin`, `@config`, `@source`) from a page's Tailwind CSS. */
function tailwindInput(css: string, warnings: Warnings) {
  return css.replace(/@(import|plugin|config|source|reference)\b[^;]*;/gi, (m, directive: string) => {
    warnings.add(`Ignored @${directive.toLowerCase()} in the Tailwind styles (only @theme, @utility, @variant, @custom-variant, @layer and @apply are supported)`);
    return "";
  });
}

let tailwindIndexCss: Promise<string> | null = null;
const loadTailwindIndex = () => (tailwindIndexCss ??= Bun.file(Bun.resolveSync("tailwindcss/index.css", import.meta.dir)).text());

/**
 * Tailwind v4 compiled on the server: the page's classes (`candidates`) against Tailwind's own stylesheet plus the page's
 * `<style type="text/tailwindcss">` CSS (@theme, @utility, @apply …). Nothing else can be loaded.
 */
export async function compileTailwind(candidates: Iterable<string>, pageCss = ""): Promise<string> {
  const index = await loadTailwindIndex();
  const { compile } = await loadTailwind();
  const compiler = await compile(`@import "tailwindcss";\n${pageCss}`, {
    base: "/",
    loadStylesheet: async (id) => {
      if (id !== "tailwindcss") throw new Error(`Cannot load ${id}`);
      return { path: "tailwindcss/index.css", base: "/", content: index };
    },
    loadModule: async (id) => {
      throw new Error(`Cannot load ${id}`);
    },
  });
  return compiler.build([...candidates]);
}

/** The DOM surface used here (jsdom implements it); typed structurally so the server code does not take in lib.dom. */
interface DomNode {
  readonly nodeName: string;
}
interface DomElement extends DomNode {
  readonly tagName: string;
  readonly attributes: Iterable<{ readonly name: string; readonly value: string }>;
  readonly childNodes: Iterable<DomNode>;
  textContent: string | null;
  innerHTML: string;
  readonly outerHTML: string;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  remove(): void;
  replaceWith(...nodes: DomNode[]): void;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): Iterable<DomElement>;
}
interface DomDocument {
  readonly body: DomElement;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): Iterable<DomElement>;
  createElement(tag: string): DomElement;
}

/**
 * jsdom, DOMPurify and Tailwind are heavy: loaded the first time a page or image is sanitized, not when the API or the
 * worker starts (both import the core).
 */
let domLibs: Promise<{ JSDOM: typeof import("jsdom").JSDOM; VirtualConsole: typeof import("jsdom").VirtualConsole; createDOMPurify: typeof import("dompurify").default }> | null = null;
const loadDomLibs = () =>
  (domLibs ??= Promise.all([import("jsdom"), import("dompurify")]).then(([jsdom, dompurify]) => ({ JSDOM: jsdom.JSDOM, VirtualConsole: jsdom.VirtualConsole, createDOMPurify: dompurify.default })));
let tailwindLib: Promise<typeof import("tailwindcss")> | null = null;
const loadTailwind = () => (tailwindLib ??= import("tailwindcss"));

/** A jsdom document that neither runs scripts nor logs its CSS parser's complaints about the page's styles, and its purifier. */
const parse = async (html: string) => {
  const { JSDOM, VirtualConsole, createDOMPurify } = await loadDomLibs();
  const dom = new JSDOM(html, { virtualConsole: new VirtualConsole() });
  // DOMPurify takes jsdom's window in place of a browser's.
  const purifier = () => createDOMPurify(dom.window as unknown as Parameters<typeof createDOMPurify>[0]);
  return { window: dom.window, document: dom.window.document as DomDocument, purifier };
};
/** Wrapper elements DOMPurify reports as removed when it unwraps a parsed document. */
const UNWRAPPED = new Set(["html", "head", "body"]);

const MAX_TITLE = 200;
const MAX_DESCRIPTION = 500;
const clean = (s: string | null | undefined, max: number) => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};

/**
 * A landing page as an admin sent it (a whole document or a fragment) → what may be stored and served. See
 * `landingContract.saveDraft` for the rules as admins read them.
 */
export async function sanitizeLandingDocument(input: string): Promise<SanitizedLanding> {
  const warnings = new Warnings();
  const dom = await parse(input);
  const doc = dom.document;

  const title = clean(doc.querySelector("title")?.textContent, MAX_TITLE);
  const description = clean(doc.querySelector('meta[name="description" i]')?.getAttribute("content"), MAX_DESCRIPTION);
  let ogImageUrl = clean(doc.querySelector('meta[property="og:image" i]')?.getAttribute("content"), 2000);
  if (ogImageUrl && !isAllowedImageUrl(ogImageUrl)) {
    warnings.add("Ignored og:image: it must be an https URL or a /files/… address");
    ogImageUrl = null;
  }

  // Scripts: none run. The Tailwind CDN means "compile my classes"; an inline tailwind.config cannot be honoured safely.
  let tailwind = false;
  for (const script of [...doc.querySelectorAll("script")]) {
    const src = script.getAttribute("src");
    if (src && TAILWIND_CDN.test(src)) tailwind = true;
    else if (!src && /\btailwind\.config\s*=/.test(script.textContent ?? "")) {
      tailwind = true;
      warnings.add('Ignored the inline tailwind.config script: put theme values in a <style type="text/tailwindcss"> block with @theme instead');
    } else if (script.getAttribute("type")?.toLowerCase() !== "application/ld+json") {
      warnings.add("Removed a <script> element (landing pages are served without JavaScript)");
    } else warnings.add("Removed a JSON-LD <script> (the page gets its own structured data)");
    script.remove();
  }

  // Stylesheets: allowlisted links become @imports; <style> blocks are collected (Tailwind ones apart).
  const linkImports: string[] = [];
  for (const link of [...doc.querySelectorAll("link")]) {
    const rel = (link.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
    const href = link.getAttribute("href") ?? "";
    if (rel.includes("stylesheet")) {
      if (isAllowedStylesheet(href)) linkImports.push(`@import url("${cssUrl(href.startsWith("//") ? `https:${href}` : href)}");`);
      else warnings.add(`Removed a stylesheet from a host that is not allowed (${describeHost(href)}); allowed: ${LANDING_STYLESHEET_HOSTS.join(", ")}`);
    } else if (!rel.some((r) => ["preconnect", "dns-prefetch", "icon", "shortcut", "apple-touch-icon", "canonical", "alternate", "manifest"].includes(r))) {
      warnings.add(`Removed a <link rel="${rel.join(" ")}"> element`);
    }
    link.remove();
  }
  let pageCss = "";
  let tailwindCss = "";
  for (const style of [...doc.querySelectorAll("style")]) {
    if ((style.getAttribute("type") ?? "").toLowerCase() === "text/tailwindcss") {
      tailwind = true;
      tailwindCss += `${style.textContent ?? ""}\n`;
    } else pageCss += `${style.textContent ?? ""}\n`;
    style.remove();
  }
  // <template> content is a separate fragment that the checks below (and querySelectorAll) do not reach, and a page
  // without script has no use for it: templates go, whatever they hold.
  for (const el of [...doc.querySelectorAll("template, base, meta[http-equiv], object, embed, applet, frame, frameset")]) {
    warnings.add(`Removed a <${el.tagName.toLowerCase()}> element`);
    el.remove();
  }

  const body = doc.body;
  // Forms may only post to this site; iframes only show allowlisted video players.
  for (const form of [...body.querySelectorAll("form")]) {
    if (isSameSiteAction(form.getAttribute("action"))) continue;
    warnings.add(`Removed a <form> that posts off-site (${describeHost(form.getAttribute("action") ?? "")})`);
    form.replaceWith(...form.childNodes);
  }
  for (const frame of [...body.querySelectorAll("iframe")]) {
    const src = frame.getAttribute("src") ?? "";
    if (isAllowedEmbed(src)) continue;
    warnings.add(`Removed an <iframe> from a host that is not allowed (${describeHost(src) || "no src"}); allowed: ${LANDING_VIDEO_HOSTS.join(", ")}`);
    frame.remove();
  }
  // Placeholders that become markup cannot sit inside an attribute. Removed until none is left, so a nested one
  // ({{waitlist_{{courses}}form}}) cannot reassemble.
  for (const el of [...body.querySelectorAll("*")]) {
    for (const attr of [...el.attributes]) {
      let value = attr.value;
      for (let before = ""; before !== value; ) {
        before = value;
        value = value.replace(PLACEHOLDER, (m, name: string) => {
          if (!BLOCK_PLACEHOLDERS.has(name)) return m;
          warnings.add(`Removed {{${name}}} from the ${attr.name} attribute of <${el.tagName.toLowerCase()}>: it becomes markup, so put it in the page's content`);
          return "";
        });
      }
      if (value !== attr.value) el.setAttribute(attr.name, value);
    }
  }
  // The body's own class and style (e.g. Tailwind's bg-*) carry over on a wrapper.
  let content = body.innerHTML;
  const bodyClass = body.getAttribute("class");
  const bodyStyle = body.getAttribute("style");
  if (bodyClass || bodyStyle) {
    const wrapper = doc.createElement("div");
    wrapper.setAttribute("data-landing-body", "");
    if (bodyClass) wrapper.setAttribute("class", bodyClass);
    if (bodyStyle) wrapper.setAttribute("style", bodyStyle);
    wrapper.innerHTML = content;
    content = wrapper.outerHTML;
  }

  const purify = dom.purifier();
  purify.addHook("afterSanitizeAttributes", (node) => {
    const el = node as unknown as DomElement;
    if (el.tagName === "IFRAME" && !isAllowedEmbed(el.getAttribute("src") ?? "")) el.setAttribute("src", "about:blank");
    if (el.tagName === "FORM" && !isSameSiteAction(el.getAttribute("action"))) el.removeAttribute("action");
    if (el.getAttribute("target") === "_blank") el.setAttribute("rel", "noopener noreferrer");
    const style = el.getAttribute?.("style");
    if (style) {
      let next = style;
      for (const [pattern, replacement, message] of DANGEROUS_CSS) {
        next = next.replace(pattern, (...args) => {
          warnings.add(message);
          return replacement.replace("$1", typeof args[1] === "string" ? args[1] : "");
        });
      }
      if (next !== style) el.setAttribute("style", next);
    }
  });
  let html = purify.sanitize(content, {
    ADD_TAGS: ["iframe"],
    ADD_ATTR: ["allow", "allowfullscreen", "frameborder", "target", "loading", "referrerpolicy", "data-landing-body"],
    FORBID_TAGS: ["style", "link", "meta", "base", "object", "embed", "script", "noscript", "template"],
    ALLOW_DATA_ATTR: true,
  });
  for (const removed of purify.removed) {
    if ("element" in removed && removed.element) {
      const tag = (removed.element as unknown as DomNode).nodeName.toLowerCase();
      if (tag && !tag.startsWith("#") && !UNWRAPPED.has(tag)) warnings.add(`Removed a <${tag}> element`);
    } else if ("attribute" in removed && removed.attribute) {
      const name = removed.attribute.name.toLowerCase();
      const from = (removed.from as unknown as DomNode | undefined)?.nodeName.toLowerCase() ?? "element";
      if (name.startsWith("on")) warnings.add(`Removed the event handler ${name} from <${from}> (landing pages are served without JavaScript)`);
      else if (/^\s*(?:java|vb)script:/i.test(removed.attribute.value)) warnings.add(`Removed a javascript: URL from the ${name} attribute of <${from}>`);
      else warnings.add(`Removed the ${name} attribute from <${from}>`);
    }
  }

  // Placeholders: one spelling; unknown ones stay as text and are reported.
  html = html.replace(PLACEHOLDER, (m, name: string) => {
    if (KNOWN_PLACEHOLDERS.has(name)) return `{{${name}}}`;
    warnings.add(`Unknown placeholder {{${name}}} is left as text (known: ${[...KNOWN_PLACEHOLDERS].map((p) => `{{${p}}}`).join(", ")})`);
    return m;
  });

  const page = sanitizeCss(pageCss, warnings);
  let compiled = "";
  if (tailwind) {
    const classes = new Set<string>();
    const scan = (await parse(`<body>${html}</body>`)).document;
    for (const el of scan.querySelectorAll("[class]")) for (const c of (el.getAttribute("class") ?? "").split(/\s+/)) if (c) classes.add(c);
    try {
      compiled = sanitizeCss(await compileTailwind(classes, tailwindInput(tailwindCss, warnings)), warnings).css;
      warnings.add(`Compiled ${classes.size} Tailwind classes to static CSS (the Tailwind script itself is not served)`);
    } catch (error) {
      warnings.add(`Tailwind classes could not be compiled (${error instanceof Error ? error.message.slice(0, 200) : "error"}); the page is saved without them`);
    }
  }
  const imports = [...new Set([...linkImports, ...page.imports])];
  // The whole stylesheet is emitted inside <style>: nothing in it may close the element.
  const styles = closeProof([imports.join("\n"), page.css, compiled].filter(Boolean).join("\n\n"));
  dom.window.close();
  return { html: html.trim(), styles, title, description, ogImageUrl, warnings: warnings.list() };
}

/**
 * An uploaded SVG made safe to serve as an image: DOMPurify's SVG profile (no script, foreignObject or event handlers)
 * and no references outside the file (`href`/`xlink:href` other than `#fragment` or inline images). Null when nothing
 * of an SVG is left.
 */
export async function sanitizeSvg(svg: string): Promise<{ svg: string; warnings: string[] } | null> {
  const warnings = new Warnings();
  const dom = await parse("");
  const purify = dom.purifier();
  purify.addHook("afterSanitizeAttributes", (node) => {
    const el = node as unknown as DomElement;
    for (const name of ["href", "xlink:href"]) {
      const value = el.getAttribute?.(name);
      if (value && !value.startsWith("#") && !/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(value)) {
        warnings.add(`Removed an external reference (${name}) from <${el.tagName.toLowerCase()}>`);
        el.removeAttribute(name);
      }
    }
  });
  let out = purify.sanitize(svg.replace(/^\uFEFF/, ""), { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ["foreignObject", "style"], FORBID_ATTR: ["style"] });
  for (const removed of purify.removed) {
    if ("element" in removed && removed.element) {
      const tag = (removed.element as unknown as DomNode).nodeName.toLowerCase();
      if (!tag.startsWith("#") && !UNWRAPPED.has(tag)) warnings.add(`Removed a <${tag}> element`);
    } else if ("attribute" in removed && removed.attribute) warnings.add(`Removed the ${removed.attribute.name} attribute`);
  }
  dom.window.close();
  out = out.trim();
  if (!/^<svg[\s>]/i.test(out)) return null;
  if (!/^<svg[^>]*\sxmlns=/i.test(out)) out = out.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  return { svg: out, warnings: warnings.list() };
}
