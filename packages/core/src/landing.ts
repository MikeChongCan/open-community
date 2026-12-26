import { pageBrandTokens } from "@terminus/contract/brand";
import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Brand } from "@terminus/config/brand";
import { LANDING_ASSET_MAX_BYTES, LANDING_ASSET_TYPES, LANDING_STYLESHEET_HOSTS, LANDING_VIDEO_HOSTS } from "@terminus/contract/landing";
import type { LaunchMode } from "@terminus/contract/waitlist";
import { schema, type Conn, type Db } from "@terminus/db";
import { isLocale, LOCALES, type Locale } from "@terminus/i18n";
import { translate } from "@terminus/i18n/server";
import { audit } from "./audit";
import { settingsBrand } from "./brand";
import { DomainError, type Ctx } from "./context";
import { isAllowedImageUrl, sanitizeLandingDocument, sanitizeSvg } from "./landing-sanitize";
import { assertAdmin } from "./permissions";
import { publicCourses } from "./purchases";
import { settingsStoreOf } from "./settings";
import { resolveStorage } from "./storage";
import { fileUrl, presentUpload } from "./uploads";
import { launchModeOf, waitlistFormHtml, type WaitlistFormState } from "./waitlist";

export { sanitizeLandingDocument, sanitizeSvg, compileTailwind } from "./landing-sanitize";

/**
 * Landing pages (admin-defined, per language): every save is a sanitized version, publishing points the page at one.
 * The API serves the published version at "/" to visitors who are not signed in, inside its own head and a CSP that
 * runs no script (`LANDING_CSP`); placeholders are filled in per request (`renderLandingPage`).
 */

const { landingPages, landingPageVersions, uploads, actors } = schema;
type VersionRow = typeof landingPageVersions.$inferSelect;
type PageRow = typeof landingPages.$inferSelect;
type Card = Awaited<ReturnType<typeof publicCourses>>["items"][number];

/** The Content-Security-Policy of a served landing page: no script at all, styles and fonts from the allowlist, video embeds only. */
export const LANDING_CSP = [
  "default-src 'self'",
  "script-src 'none'",
  `style-src 'self' 'unsafe-inline' ${LANDING_STYLESHEET_HOSTS.map((h) => `https://${h}`).join(" ")}`,
  "img-src 'self' data: https:",
  `font-src 'self' data: ${LANDING_STYLESHEET_HOSTS.map((h) => `https://${h}`).join(" ")}`,
  `frame-src ${LANDING_VIDEO_HOSTS.map((h) => `https://${h}`).join(" ")}`,
  "form-action 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'self'",
].join("; ");

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function presentVersion(row: VersionRow, people: Map<string, string>) {
  return {
    id: row.id,
    locale: row.locale as Locale,
    source: row.source,
    html: row.html,
    styles: row.styles,
    title: row.title,
    description: row.description,
    ogImageUrl: row.ogImageUrl,
    warnings: row.warnings,
    note: row.note,
    createdBy: row.createdById ? { id: row.createdById, name: people.get(row.createdById) ?? "" } : null,
    createdAt: row.createdAt,
  };
}

async function names(db: Conn, ids: (string | null)[]) {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))];
  if (!wanted.length) return new Map<string, string>();
  const rows = await db.select({ id: actors.id, name: actors.displayName }).from(actors).where(inArray(actors.id, wanted));
  return new Map(rows.map((r) => [r.id, r.name]));
}

function statusOf(locale: Locale, page: PageRow | undefined, draftAt: Date | null) {
  const published = page?.publishedVersionId ?? null;
  const draft = page?.draftVersionId ?? null;
  return {
    locale,
    status: !draft && !published ? ("none" as const) : !published ? ("draft" as const) : draft && draft !== published ? ("changed" as const) : ("published" as const),
    publishedVersionId: published,
    draftVersionId: draft,
    publishedAt: page?.publishedAt ?? null,
    updatedAt: draftAt ?? page?.updatedAt ?? null,
  };
}

async function pageRow(db: Conn, communityId: string, locale: Locale) {
  const [row] = await db.select().from(landingPages).where(and(eq(landingPages.communityId, communityId), eq(landingPages.locale, locale)));
  return row;
}

async function versionRow(db: Conn, communityId: string, locale: Locale, versionId: string) {
  const [row] = await db
    .select()
    .from(landingPageVersions)
    .where(and(eq(landingPageVersions.id, versionId), eq(landingPageVersions.communityId, communityId), eq(landingPageVersions.locale, locale)));
  if (!row) throw new DomainError("NOT_FOUND", "Landing page version not found", "LANDING_VERSION_NOT_FOUND");
  return row;
}

async function localeStatus(db: Conn, communityId: string, locale: Locale) {
  const page = await pageRow(db, communityId, locale);
  const [draft] = page?.draftVersionId ? await db.select({ createdAt: landingPageVersions.createdAt }).from(landingPageVersions).where(eq(landingPageVersions.id, page.draftVersionId)) : [];
  return statusOf(locale, page, draft?.createdAt ?? null);
}

/** Every language's landing page status. Admins (or agents with `landing.read`). */
export async function listLandingPages(ctx: Ctx) {
  assertAdmin(ctx, "landing.read");
  const pages = await ctx.db.select().from(landingPages).where(eq(landingPages.communityId, ctx.viewer.communityId));
  const draftIds = pages.map((p) => p.draftVersionId).filter((id): id is string => !!id);
  const drafts = draftIds.length ? await ctx.db.select({ id: landingPageVersions.id, createdAt: landingPageVersions.createdAt }).from(landingPageVersions).where(inArray(landingPageVersions.id, draftIds)) : [];
  return {
    items: LOCALES.map((locale) => {
      const page = pages.find((p) => p.locale === locale);
      return statusOf(locale, page, drafts.find((d) => d.id === page?.draftVersionId)?.createdAt ?? null);
    }),
  };
}

/** One language's draft and published versions. */
export async function getLandingPage(ctx: Ctx, input: { locale: Locale }) {
  assertAdmin(ctx, "landing.read");
  const page = await pageRow(ctx.db, ctx.viewer.communityId, input.locale);
  const ids = [page?.draftVersionId, page?.publishedVersionId].filter((id): id is string => !!id);
  const rows = ids.length ? await ctx.db.select().from(landingPageVersions).where(inArray(landingPageVersions.id, ids)) : [];
  const people = await names(ctx.db, rows.map((r) => r.createdById));
  const find = (id: string | null | undefined) => {
    const row = id ? rows.find((r) => r.id === id) : undefined;
    return row ? presentVersion(row, people) : null;
  };
  return { locale: input.locale, draft: find(page?.draftVersionId), published: find(page?.publishedVersionId) };
}

/** One saved version, any age (to load it into the editor). */
export async function getLandingVersion(ctx: Ctx, input: { locale: Locale; versionId: string }) {
  assertAdmin(ctx, "landing.read");
  const row = await versionRow(ctx.db, ctx.viewer.communityId, input.locale, input.versionId);
  return presentVersion(row, await names(ctx.db, [row.createdById]));
}

/** Sanitizes the HTML and saves it as the language's new draft version. */
export async function saveLandingDraft(
  ctx: Ctx,
  input: { locale: Locale; html: string; title?: string | null; description?: string | null; ogImageUrl?: string | null; note?: string | null },
) {
  assertAdmin(ctx, "landing.write");
  const sanitized = await sanitizeLandingDocument(input.html);
  const warnings = [...sanitized.warnings];
  let ogImageUrl = sanitized.ogImageUrl;
  if (input.ogImageUrl !== undefined) {
    const given = input.ogImageUrl?.trim() || null;
    if (given && !isAllowedImageUrl(given)) warnings.push("Ignored the OG image: it must be an https URL or a /files/… address");
    else ogImageUrl = given;
  }
  const row = await ctx.db.transaction(async (tx) => {
    const [version] = await tx
      .insert(landingPageVersions)
      .values({
        communityId: ctx.viewer.communityId,
        locale: input.locale,
        source: input.html,
        html: sanitized.html,
        styles: sanitized.styles,
        title: input.title !== undefined ? input.title?.trim() || null : sanitized.title,
        description: input.description !== undefined ? input.description?.trim() || null : sanitized.description,
        ogImageUrl,
        warnings,
        createdById: ctx.viewer.id,
        note: input.note?.trim() || null,
      })
      .returning();
    await tx
      .insert(landingPages)
      .values({ communityId: ctx.viewer.communityId, locale: input.locale, draftVersionId: version!.id })
      .onConflictDoUpdate({ target: [landingPages.communityId, landingPages.locale], set: { draftVersionId: version!.id, updatedAt: new Date() } });
    await audit(ctx, tx, "landing.saveDraft", "landing_page_version", version!.id, { locale: input.locale, warnings: warnings.length });
    return version!;
  });
  const people = await names(ctx.db, [row.createdById]);
  return { versionId: row.id, warnings, version: presentVersion(row, people) };
}

/** Publishes the draft, or an earlier version (rollback). */
export async function publishLandingPage(ctx: Ctx, input: { locale: Locale; versionId?: string }) {
  assertAdmin(ctx, "landing.write");
  const page = await pageRow(ctx.db, ctx.viewer.communityId, input.locale);
  const versionId = input.versionId ?? page?.draftVersionId;
  if (!versionId) throw new DomainError("BAD_REQUEST", "Save a draft of this page before publishing it", "LANDING_NO_DRAFT");
  await versionRow(ctx.db, ctx.viewer.communityId, input.locale, versionId);
  await ctx.db.transaction(async (tx) => {
    await tx
      .insert(landingPages)
      .values({ communityId: ctx.viewer.communityId, locale: input.locale, publishedVersionId: versionId, draftVersionId: versionId, publishedAt: new Date() })
      .onConflictDoUpdate({ target: [landingPages.communityId, landingPages.locale], set: { publishedVersionId: versionId, publishedAt: new Date(), updatedAt: new Date() } });
    await audit(ctx, tx, "landing.publish", "landing_page_version", versionId, { locale: input.locale });
  });
  return localeStatus(ctx.db, ctx.viewer.communityId, input.locale);
}

export async function unpublishLandingPage(ctx: Ctx, input: { locale: Locale }) {
  assertAdmin(ctx, "landing.write");
  await ctx.db.transaction(async (tx) => {
    const where = and(eq(landingPages.communityId, ctx.viewer.communityId), eq(landingPages.locale, input.locale));
    const [page] = await tx.select({ publishedVersionId: landingPages.publishedVersionId }).from(landingPages).where(where).for("update");
    if (!page?.publishedVersionId) return;
    await tx.update(landingPages).set({ publishedVersionId: null, publishedAt: null, updatedAt: new Date() }).where(where);
    // The audit subject is the version taken offline.
    await audit(ctx, tx, "landing.unpublish", "landing_page_version", page.publishedVersionId, { locale: input.locale });
  });
  return localeStatus(ctx.db, ctx.viewer.communityId, input.locale);
}

/** Saved versions, newest first (the last 100). */
export async function listLandingVersions(ctx: Ctx, input: { locale: Locale }) {
  assertAdmin(ctx, "landing.read");
  const page = await pageRow(ctx.db, ctx.viewer.communityId, input.locale);
  const rows = await ctx.db
    .select()
    .from(landingPageVersions)
    .where(and(eq(landingPageVersions.communityId, ctx.viewer.communityId), eq(landingPageVersions.locale, input.locale)))
    .orderBy(desc(landingPageVersions.createdAt))
    .limit(100);
  const people = await names(ctx.db, rows.map((r) => r.createdById));
  return {
    items: rows.map((r) => {
      const { source: _source, html: _html, styles: _styles, ...rest } = presentVersion(r, people);
      return { ...rest, size: r.source.length, isPublished: r.id === page?.publishedVersionId, isDraft: r.id === page?.draftVersionId };
    }),
  };
}

/** What the page looks like served (noindex): the draft or a given version, with this deployment's brand and courses. */
export async function previewLandingPage(ctx: Ctx, input: { locale: Locale; versionId?: string }) {
  assertAdmin(ctx, "landing.read");
  const page = await pageRow(ctx.db, ctx.viewer.communityId, input.locale);
  const versionId = input.versionId ?? page?.draftVersionId ?? page?.publishedVersionId;
  if (!versionId) throw new DomainError("BAD_REQUEST", "Save a draft of this page before publishing it", "LANDING_NO_DRAFT");
  const version = await versionRow(ctx.db, ctx.viewer.communityId, input.locale, versionId);
  const brand = ctx.brand ? await ctx.brand() : await settingsBrand(settingsStoreOf(ctx));
  const courses = (await publicCourses(ctx.db, { communityId: ctx.viewer.communityId, provider: ctx.coursePurchase })).items;
  const base = (brand.webUrl || ctx.webUrl || "").replace(/\/+$/, "");
  const html = renderLandingPage({
    version,
    brand,
    locale: input.locale,
    courses,
    launchMode: await launchModeOf(settingsStoreOf(ctx)),
    newsletterSignup: !!ctx.newsletterSignup,
    head: { base, canonical: `${base}/`, alternates: [] },
    waitlist: { state: null, ref: null, source: {} },
    preview: true,
  });
  return { html, versionId: version.id };
}

/** Whether any landing page is published on the instance: one indexed lookup, so "/" stays cheap without one. */
export async function anyLandingPublished(db: Db) {
  const [row] = await db.select({ locale: landingPages.locale }).from(landingPages).where(isNotNull(landingPages.publishedVersionId)).limit(1);
  return !!row;
}

/** The published version per language (served at "/"). */
export async function publishedLandingPages(db: Db, communityId: string): Promise<Map<Locale, VersionRow>> {
  const rows = await db
    .select({ version: landingPageVersions })
    .from(landingPages)
    .innerJoin(landingPageVersions, eq(landingPageVersions.id, landingPages.publishedVersionId))
    .where(eq(landingPages.communityId, communityId));
  return new Map(rows.filter((r) => isLocale(r.version.locale)).map((r) => [r.version.locale as Locale, r.version]));
}

/** Any version of the community (for the admin's `?landing_preview=<id>`); null when it is not theirs. */
export async function landingVersionById(db: Db, communityId: string, versionId: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(versionId)) return null;
  const [row] = await db.select().from(landingPageVersions).where(and(eq(landingPageVersions.id, versionId), eq(landingPageVersions.communityId, communityId)));
  return row ?? null;
}

// --- Assets -----------------------------------------------------------------------------------------

const ASSET_EXTENSIONS: Record<(typeof LANDING_ASSET_TYPES)[number], string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/avif": ".avif",
  "image/svg+xml": ".svg",
};

/** The first bytes each raster type starts with, so a mislabelled or disguised file is refused. */
function looksLike(contentType: string, bytes: Uint8Array) {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  const ascii = (from: number, text: string) => [...text].every((ch, i) => bytes[from + i] === ch.charCodeAt(0));
  switch (contentType) {
    case "image/png":
      return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case "image/jpeg":
      return starts(0xff, 0xd8, 0xff);
    case "image/gif":
      return ascii(0, "GIF8");
    case "image/webp":
      return ascii(0, "RIFF") && ascii(8, "WEBP");
    case "image/avif":
      return ascii(4, "ftyp") && (ascii(8, "avif") || ascii(8, "avis"));
    default:
      return true;
  }
}

/**
 * Stores an image for landing pages (bytes in hand, base64 over the API and MCP) as a public `page_image` upload.
 * Raster images must be what they claim; SVG is sanitized first. Returns its URL and what sanitizing removed.
 */
export async function uploadLandingAsset(ctx: Ctx, input: { filename: string; contentType: (typeof LANDING_ASSET_TYPES)[number]; dataBase64: string }) {
  assertAdmin(ctx, "landing.write");
  if (!ctx.files) throw new DomainError("BAD_REQUEST", "File uploads are not configured", "FILE_UPLOADS_NOT_CONFIGURED");
  const maxLabel = `${LANDING_ASSET_MAX_BYTES / 1024 / 1024} MB`;
  const invalid = () => new DomainError("BAD_REQUEST", `Landing page images must be PNG, JPEG, WebP, GIF, AVIF or SVG files up to ${maxLabel}`, "LANDING_ASSET_INVALID", { max: maxLabel });
  const contentType = input.contentType;
  if (!(LANDING_ASSET_TYPES as readonly string[]).includes(contentType)) throw invalid();
  let bytes: Uint8Array = Uint8Array.from(Buffer.from(input.dataBase64.replace(/^data:[^,]*,/, ""), "base64"));
  if (!bytes.byteLength || bytes.byteLength > LANDING_ASSET_MAX_BYTES || !looksLike(contentType, bytes)) throw invalid();
  let warnings: string[] = [];
  if (contentType === "image/svg+xml") {
    const clean = await sanitizeSvg(new TextDecoder().decode(bytes));
    if (!clean) throw invalid();
    warnings = clean.warnings;
    bytes = new TextEncoder().encode(clean.svg);
  }
  const id = Bun.randomUUIDv7();
  const key = `public/${ctx.viewer.communityId}/${id}${ASSET_EXTENSIONS[contentType]}`;
  const storage = await resolveStorage(ctx.files.storage);
  const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  if (storage.put) await storage.put(key, body, contentType);
  else {
    const put = await storage.presignPut(key, { contentType, size: bytes.byteLength }, 300);
    const res = await fetch(put.url, { method: "PUT", headers: put.headers, body });
    if (!res.ok) throw new Error(`Storing ${key} failed: ${res.status}`);
  }
  const filename = input.filename.replace(/[\\/\u0000-\u001f]/g, "_").trim().slice(0, 200) || `image${ASSET_EXTENSIONS[contentType]}`;
  const row = await ctx.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(uploads)
      .values({ id, communityId: ctx.viewer.communityId, ownerId: ctx.viewer.id, key, purpose: "page_image", contentType, size: bytes.byteLength, filename, public: true, status: "ready", completedAt: new Date() })
      .returning();
    await audit(ctx, tx, "landing.uploadAsset", "upload", id, { contentType, size: bytes.byteLength });
    return created!;
  });
  return { asset: presentAsset(ctx, row), warnings };
}

function presentAsset(ctx: Ctx, row: typeof uploads.$inferSelect) {
  const p = presentUpload(ctx.files!, row);
  return { id: p.id, url: p.url, filename: p.filename, contentType: p.contentType, size: p.size, createdAt: p.createdAt };
}

/** Community page images (landing assets and the About/rules images), newest first. */
export async function listLandingAssets(ctx: Ctx) {
  assertAdmin(ctx, "landing.read");
  if (!ctx.files) return { items: [] };
  const rows = await ctx.db
    .select()
    .from(uploads)
    .where(and(eq(uploads.communityId, ctx.viewer.communityId), eq(uploads.purpose, "page_image"), eq(uploads.status, "ready"), isNull(uploads.spaceId)))
    .orderBy(desc(uploads.createdAt))
    .limit(200);
  return { items: rows.map((r) => presentAsset(ctx, r)) };
}

// --- Rendering --------------------------------------------------------------------------------------

/**
 * Styles the generated markup ({{waitlist_form}}, {{courses}}) starts with. Every rule but the one hiding the
 * bot trap is inside `:where()`, so any selector of the page's own CSS wins.
 */
export const LANDING_DEFAULT_STYLES = `
:where(.tm-landing){margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,"PingFang SC","Noto Sans SC",sans-serif;line-height:1.5;color:#1f1d1a}
:where(.tm-landing) :where(img){max-width:100%;height:auto}
:where([data-landing-body]){min-height:100vh}
:where(.tm-waitlist-form){display:flex;flex-direction:column;gap:.75rem;width:100%;max-width:34rem;font:inherit}
:where(.tm-waitlist-fields){display:flex;flex-wrap:wrap;gap:.5rem}
:where(.tm-waitlist-label){display:flex;flex:1 1 12rem;flex-direction:column;gap:.25rem;font-size:.875rem}
:where(.tm-waitlist-label-text){position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
:where(.tm-waitlist-input){box-sizing:border-box;width:100%;height:2.75rem;padding:0 .875rem;border:1px solid #d6d3ce;border-radius:.625rem;background:#fff;color:#1f1d1a;font:inherit}
:where(.tm-waitlist-input):focus{outline:2px solid var(--tm-accent,#3354e8);outline-offset:1px}
:where(.tm-waitlist-button,.tm-button){display:inline-flex;align-items:center;justify-content:center;height:2.75rem;padding:0 1.25rem;border:0;border-radius:.625rem;background:var(--tm-accent,#3354e8);color:#fff;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
:where(.tm-waitlist-button,.tm-button):hover{filter:brightness(1.08)}
:where(.tm-waitlist-newsletter){display:flex;align-items:center;gap:.5rem;font-size:.875rem;color:#57534e}
:where(.tm-waitlist-hp){position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
.tm-waitlist-form .tm-waitlist-name{display:none!important}
:where(.tm-waitlist-status){padding:.875rem 1rem;border-radius:.625rem;background:#ecfdf3;color:#05603a;font-weight:500}
:where(.tm-waitlist-error){margin:0;color:#b42318;font-size:.875rem}
:where(.tm-courses){display:grid;grid-template-columns:repeat(auto-fill,minmax(16rem,1fr));gap:1.25rem}
:where(.tm-course-card){display:flex;flex-direction:column;overflow:hidden;border:1px solid #e7e5e4;border-radius:1rem;background:#fff;color:inherit;text-decoration:none}
:where(.tm-course-card):hover{border-color:#a8a29e}
:where(.tm-course-cover){aspect-ratio:16/9;width:100%;object-fit:cover;background:#f5f5f4}
:where(.tm-course-emoji){display:flex;align-items:center;justify-content:center;aspect-ratio:16/9;background:#f5f5f4;font-size:2.5rem}
:where(.tm-course-body){display:flex;flex:1;flex-direction:column;gap:.375rem;padding:1rem}
:where(.tm-course-title){margin:0;font-size:1.0625rem;font-weight:600}
:where(.tm-course-subtitle){margin:0;color:#57534e;font-size:.875rem}
:where(.tm-course-meta){margin-top:auto;padding-top:.5rem;color:#57534e;font-size:.8125rem}
:where(.tm-course-price){font-weight:600;color:#1f1d1a}
`.trim();

export type LandingRenderInput = {
  version: Pick<VersionRow, "html" | "styles" | "title" | "description" | "ogImageUrl">;
  brand: Brand;
  locale: Locale;
  courses: Card[];
  launchMode: LaunchMode;
  /** Offer "also send me the newsletter" in the waitlist form. */
  newsletterSignup: boolean;
  /** The site's base URL (relative image URLs become absolute against it), canonical address and hreflang alternates (see seo.ts in the API). */
  head: { base: string; canonical: string; alternates: { hreflang: string; href: string }[] };
  /** The waitlist form's state after a no-JS post (`/?waitlist=…`), the share code in the address (`?ref=`) and where the visitor came from. */
  waitlist: WaitlistFormState;
  /** An admin's preview: noindex, no canonical. */
  preview?: boolean;
};

const absolute = (base: string, url: string | null | undefined) => {
  if (!url) return null;
  try {
    return new URL(url, `${base || "http://localhost"}/`).href;
  } catch {
    return null;
  }
};

function coursesHtml(locale: Locale, courses: Card[]) {
  if (!courses.length) return `<div class="tm-courses tm-courses-empty"></div>`;
  const cards = courses.map((c) => {
    const cover = c.coverUrl
      ? `<img class="tm-course-cover" src="${escapeHtml(c.coverUrl)}" alt="" loading="lazy">`
      : `<div class="tm-course-emoji" aria-hidden="true">${escapeHtml(c.emoji ?? "📘")}</div>`;
    const price = c.offer
      ? escapeHtml(c.offer.priceDisplay)
      : escapeHtml(translate(locale, /* i18n */ { id: "Free", comment: "Price label of a free course on the landing page's course cards" }));
    const lessons = escapeHtml(translate(locale, /* i18n */ { id: "{count, plural, one {# lesson} other {# lessons}}", comment: "Lesson count on the landing page's course cards" }, { count: c.lessonCount }));
    return `<a class="tm-course-card" href="/learn/${encodeURIComponent(c.slug)}">${cover}<div class="tm-course-body"><h3 class="tm-course-title">${escapeHtml(c.name)}</h3>${
      c.subtitle ? `<p class="tm-course-subtitle">${escapeHtml(c.subtitle)}</p>` : ""
    }<div class="tm-course-meta"><span class="tm-course-price">${price}</span> · <span class="tm-course-lessons">${lessons}</span></div></div></a>`;
  });
  return `<div class="tm-courses">${cards.join("")}</div>`;
}

/** Fills the placeholders: markup for the form and the courses, escaped text for the rest. Unknown ones stay. */
export function fillLandingPlaceholders(html: string, input: Omit<LandingRenderInput, "version" | "head" | "preview">) {
  const signupUrl = "/login?mode=signUp";
  const values: Record<string, () => string> = {
    waitlist_form: () => waitlistFormHtml({ locale: input.locale, launchMode: input.launchMode, newsletterSignup: input.newsletterSignup, signupUrl, ...input.waitlist }),
    courses: () => coursesHtml(input.locale, input.courses),
    "brand.name": () => escapeHtml(input.brand.name),
    "brand.logo_url": () => escapeHtml(input.brand.logoUrl ?? ""),
    login_url: () => "/login",
    signup_url: () => escapeHtml(signupUrl),
    year: () => String(new Date().getFullYear()),
    locale: () => input.locale,
  };
  return html.replace(/\{\{([A-Za-z0-9_.-]+)\}\}/g, (m, name: string) => (values[name] ? values[name]!() : m));
}

/** The whole served document: our head (title, description, canonical, hreflang, Open Graph, favicon, JSON-LD), the page's CSS and body. */
export function renderLandingPage(input: LandingRenderInput): string {
  const { version, brand, locale, head } = input;
  const base = head.base;
  const title = version.title?.trim() || brand.name;
  const description = version.description?.trim() || brand.description || "";
  const image = absolute(base, version.ogImageUrl ?? brand.logoUrl);
  const favicon = brand.faviconUrl ?? brand.logoUrl;
  const jsonLd = JSON.stringify({ "@context": "https://schema.org", "@type": "WebSite", name: brand.name, url: head.canonical, ...(description ? { description } : {}), inLanguage: locale }).replace(/</g, "\\u003c");
  const meta = [
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<title>${escapeHtml(title)}</title>`,
    description ? `<meta name="description" content="${escapeHtml(description)}">` : "",
    input.preview ? `<meta name="robots" content="noindex, nofollow">` : `<link rel="canonical" href="${escapeHtml(head.canonical)}">`,
    ...(input.preview ? [] : head.alternates.map((a) => `<link rel="alternate" hreflang="${escapeHtml(a.hreflang)}" href="${escapeHtml(a.href)}">`)),
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${escapeHtml(brand.name)}">`,
    `<meta property="og:title" content="${escapeHtml(title)}">`,
    description ? `<meta property="og:description" content="${escapeHtml(description)}">` : "",
    `<meta property="og:url" content="${escapeHtml(head.canonical)}">`,
    `<meta property="og:locale" content="${locale.replace("-", "_")}">`,
    image ? `<meta property="og:image" content="${escapeHtml(image)}">` : "",
    `<meta name="twitter:card" content="${version.ogImageUrl ? "summary_large_image" : "summary"}">`,
    favicon ? `<link rel="icon" href="${escapeHtml(favicon)}">` : "",
    `<meta name="theme-color" content="${escapeHtml(brand.color)}">`,
    `<script type="application/ld+json">${jsonLd}</script>`,
    `<style>:root{--tm-accent:${pageBrandTokens(brand.color).primary}}\n${LANDING_DEFAULT_STYLES}</style>`,
    // Sanitized on save; re-checked here so no stored stylesheet can ever close its element.
    version.styles ? `<style>${version.styles.replace(/<\/(style)/gi, "<\\/$1")}</style>` : "",
  ].filter(Boolean);
  const body = fillLandingPlaceholders(version.html, input);
  return `<!doctype html>\n<html lang="${locale}">\n<head>\n${meta.join("\n")}\n</head>\n<body class="tm-landing">\n${body}\n</body>\n</html>\n`;
}
