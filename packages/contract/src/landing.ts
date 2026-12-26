import { oc } from "@orpc/contract";
import { z } from "zod";

/**
 * Landing pages: one HTML document per language that the API serves at "/" to visitors who are not signed in, once
 * published. Admins author it in the app (/admin/landing) or push it over MCP (`landing_saveDraft`, `landing_publish`).
 * These constants are shared by the API (sanitizer, renderer, CSP) and the apps (help text).
 */

/** Stylesheets a landing page may load (`<link rel="stylesheet">`, `@import`): web fonts and a public CDN. Also the CSP's style-src and font-src. */
export const LANDING_STYLESHEET_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com", "fonts.loli.net", "cdn.jsdelivr.net"] as const;

/** Hosts a landing page may embed in an `<iframe>` (video players): YouTube, Vimeo and Bilibili. Also the CSP's frame-src. */
export const LANDING_VIDEO_HOSTS = ["www.youtube.com", "youtube.com", "www.youtube-nocookie.com", "youtube-nocookie.com", "player.vimeo.com", "player.bilibili.com"] as const;

/** Image types `landing.uploadAsset` accepts (SVG is sanitized: scripts, handlers and external references are removed). */
export const LANDING_ASSET_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/svg+xml"] as const;
/** Largest landing page image. */
export const LANDING_ASSET_MAX_BYTES = 10 * 1024 * 1024;
/** Largest landing page document (HTML as sent, before sanitizing). */
export const LANDING_HTML_MAX_CHARS = 500_000;

/** Placeholders filled in when the page is served, with what each becomes. Unknown `{{…}}` are left as they are (and reported on save). */
export const LANDING_PLACEHOLDERS = {
  "{{waitlist_form}}": "The waitlist sign-up form (plain HTML POST, works without JavaScript; class tm-waitlist-form). When the site is open it becomes a sign-up button instead.",
  "{{courses}}": "Cards of the public courses (class tm-courses, each card tm-course-card).",
  "{{brand.name}}": "The brand name.",
  "{{brand.logo_url}}": "The brand logo URL (empty when there is none).",
  "{{login_url}}": "The sign-in page.",
  "{{signup_url}}": "The sign-up page.",
  "{{year}}": "The current year.",
  "{{locale}}": "The page's language (en, zh-CN, zh-TW, es, fr).",
} as const;
export type LandingPlaceholder = keyof typeof LANDING_PLACEHOLDERS;

export const LandingLocale = z.enum(["en", "zh-CN", "zh-TW", "es", "fr"]);

export const LandingVersion = z.object({
  id: z.string(),
  locale: LandingLocale,
  source: z.string().describe("The HTML as it was sent: edit this and save it again"),
  html: z.string().describe("Sanitized body HTML, placeholders still in it"),
  styles: z.string().describe("Sanitized CSS (allowlisted @imports, the page's <style> blocks, compiled Tailwind utilities)"),
  title: z.string().nullable(),
  description: z.string().nullable(),
  ogImageUrl: z.string().nullable(),
  warnings: z.array(z.string()).describe("What sanitizing removed or changed when this version was saved"),
  note: z.string().nullable(),
  createdBy: z.object({ id: z.string(), name: z.string() }).nullable(),
  createdAt: z.date(),
});

/** A version in the history list (no HTML). */
export const LandingVersionSummary = LandingVersion.omit({ source: true, html: true, styles: true }).extend({
  size: z.number().int().describe("Characters of the HTML as sent"),
  isPublished: z.boolean(),
  isDraft: z.boolean(),
});

export const LandingLocaleStatus = z.object({
  locale: LandingLocale,
  status: z.enum(["none", "draft", "published", "changed"]).describe("none: nothing saved; draft: saved, never published; published: the draft is what visitors see; changed: a newer draft than the published version"),
  publishedVersionId: z.string().nullable(),
  draftVersionId: z.string().nullable(),
  publishedAt: z.date().nullable(),
  updatedAt: z.date().nullable(),
});

export const LandingAsset = z.object({
  id: z.string(),
  url: z.string().describe("Use it as-is in src/href (a same-origin /files/… path, or absolute with S3 storage)"),
  filename: z.string(),
  contentType: z.string(),
  size: z.number().int(),
  createdAt: z.date(),
});

const admin = { tags: ["admin"] as string[] };
const Locale = z.object({ locale: LandingLocale });

const AUTHORING = `HTML: a full document or a fragment. From a full document the <title>, <meta name="description">, <meta property="og:image">, <style> blocks and <link rel="stylesheet"> from ${LANDING_STYLESHEET_HOSTS.join(", ")} are kept; the body is the page. Sanitizing removes <script>, event handlers (on*), javascript:/vbscript: URLs, <object>, <embed>, <base>, <meta http-equiv>, forms that post off-site and iframes other than ${LANDING_VIDEO_HOSTS.join(", ")} embeds; style attributes and <style> stay. Pages are served with script-src 'none', so nothing interactive needs JavaScript. Tailwind: a page that loads the Tailwind CDN (cdn.tailwindcss.com or @tailwindcss/browser) has the classes it uses compiled to static CSS (a <style type="text/tailwindcss"> block with @theme is honoured; a JavaScript tailwind.config is not). Placeholders, filled in when served: ${Object.entries(LANDING_PLACEHOLDERS).map(([k, v]) => `${k} ${v}`).join(" ")} Unknown {{…}} stay as text and are reported. Images: upload with landing_uploadAsset and use the returned URL.`;

export const landingContract = {
  list: oc
    .route({ method: "GET", path: "/landing", summary: "Landing page status per language: nothing saved, draft only, published, or published with newer draft changes (admins)", ...admin })
    .output(z.object({ items: z.array(LandingLocaleStatus) })),
  get: oc
    .route({ method: "GET", path: "/landing/{locale}", summary: "One language's landing page: the current draft and the published version, each with the HTML as sent (source: edit it and save it again), the sanitized HTML and CSS, title, description, OG image and save warnings (admins)", ...admin })
    .input(Locale)
    .output(z.object({ locale: LandingLocale, draft: LandingVersion.nullable(), published: LandingVersion.nullable() })),
  saveDraft: oc
    .route({
      method: "POST",
      path: "/landing/{locale}/draft",
      summary: `Save a new draft version of a language's landing page (not visible until published) and get back its id and warnings: what was stripped or changed. ${AUTHORING} title, description and ogImageUrl given here win over the document's own. (admins)`,
      ...admin,
    })
    .input(
      Locale.extend({
        html: z.string().min(1).max(LANDING_HTML_MAX_CHARS),
        title: z.string().max(200).nullable().optional(),
        description: z.string().max(500).nullable().optional(),
        ogImageUrl: z.string().max(2000).nullable().optional().describe("An absolute https URL or a /files/… path"),
        note: z.string().max(500).nullable().optional().describe("What changed, shown in the version history"),
      }),
    )
    .output(z.object({ versionId: z.string(), warnings: z.array(z.string()), version: LandingVersion })),
  publish: oc
    .route({ method: "POST", path: "/landing/{locale}/publish", summary: "Publish a version of a language's landing page: the current draft by default, or any earlier version (rollback). Visitors who are not signed in then get it at / (admins)", ...admin })
    .input(Locale.extend({ versionId: z.string().uuid().optional().describe("Default: the current draft") }))
    .output(LandingLocaleStatus),
  unpublish: oc
    .route({ method: "POST", path: "/landing/{locale}/unpublish", summary: "Take a language's landing page offline; / falls back to the default language's page, then to the app's own home (admins)", ...admin })
    .input(Locale)
    .output(LandingLocaleStatus),
  versions: oc
    .route({ method: "GET", path: "/landing/{locale}/versions", summary: "Saved versions of a language's landing page, newest first, with which one is published and which is the draft (admins)", ...admin })
    .input(Locale)
    .output(z.object({ items: z.array(LandingVersionSummary) })),
  version: oc
    .route({ method: "GET", path: "/landing/{locale}/versions/{versionId}", summary: "One saved version of a language's landing page, with the HTML as sent (source: load it to edit and save again), the sanitized HTML and CSS and its warnings (admins)", ...admin })
    .input(Locale.extend({ versionId: z.string().uuid() }))
    .output(LandingVersion),
  preview: oc
    .route({ method: "GET", path: "/landing/{locale}/preview", summary: "The landing page as visitors would get it (placeholders filled, noindex), as an HTML string: the current draft, or a given version (admins)", ...admin })
    .input(Locale.extend({ versionId: z.string().uuid().optional().describe("Default: the current draft") }))
    .output(z.object({ html: z.string(), versionId: z.string() })),
  uploadAsset: oc
    .route({
      method: "POST",
      path: "/landing-assets",
      summary: `Upload an image for landing pages (${LANDING_ASSET_TYPES.join(", ")}, up to 10 MB, base64). SVG is sanitized (scripts, event handlers and external references removed). Returns the public URL to use in the page's HTML (admins)`,
      ...admin,
    })
    .input(z.object({ filename: z.string().min(1).max(255), contentType: z.enum(LANDING_ASSET_TYPES), dataBase64: z.string().min(1).max(Math.ceil((LANDING_ASSET_MAX_BYTES * 4) / 3) + 4) }))
    .output(z.object({ asset: LandingAsset, warnings: z.array(z.string()) })),
  listAssets: oc
    .route({ method: "GET", path: "/landing-assets", summary: "Images uploaded for landing pages and the community's pages, newest first, with their URLs (admins)", ...admin })
    .output(z.object({ items: z.array(LandingAsset) })),
};
