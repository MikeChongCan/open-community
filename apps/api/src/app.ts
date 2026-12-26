import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { ORPCError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { OpenAPIGenerator } from "@orpc/openapi";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { CLIENT_IP_HEADER, type Auth } from "@terminus/auth";
import { webManifest } from "@terminus/config/brand";
import {
  aboutCommunity,
  calendarFeedIcs,
  cleanReferralCode,
  confirmWaitlist,
  joinWaitlist,
  saveWaitlistSurvey,
  saveWaitlistTimezone,
  LANDING_CSP,
  landingVersionById,
  anyLandingPublished,
  launchModeOf,
  normalizeWaitlistEmail,
  publishedLandingPages,
  renderLandingPage,
  waitlistByToken,
  waitlistClientOf,
  waitlistRateKey,
  waitlistSurvey,
  waitlistSourceOf,
  readEventCalendarToken,
  cancelGuestRsvp,
  contentDisposition,
  defaultCommunity,
  DomainError,
  fileForViewer,
  handleResendWebhook,
  handleSesWebhook,
  handleStreamWebhook,
  isImageType,
  oauthGrantActive,
  readVideoStreamToken,
  resolveStorage,
  signInProviders,
  videoThumbnailTarget,
  publicCertificate,
  publicCourse,
  publicCourses,
  publicEvent,
  publicRsvp,
  RateLimitedError,
  previewInvite,
  previewUnsubscribe,
  touchLastSeen,
  unsubscribe,
  viewerFromApiKey,
  workerHeartbeats,
  type Ctx,
  type LocalStorage,
  type Viewer,
} from "@terminus/core";
import { schema, type Db } from "@terminus/db";
import { eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import type { ModuleDeps, TerminusModule } from "@terminus/sdk";
import { procedureContext, type ProcedureOptions } from "./procedures";
import { handleMcp } from "./mcp";
import { coursePageMeta, landingHead, robotsTxt, siteBase, sitemapXml } from "./seo";
import { requestLocale, serveWeb } from "./static";
import { CAPTCHA_FAILED, CAPTCHA_HEADER, needsCaptcha, TURNSTILE_FIELD, type Turnstile } from "./turnstile";
import { WAITLIST_CHALLENGE_CSP, WAITLIST_PAGE_CSP, WAITLIST_WELCOME_CSP, waitlistChallengePage, waitlistStatusPage, waitlistWelcomePage } from "./waitlist-pages";
import { LANDING_ASSET_TYPES } from "@terminus/contract/landing";
import { LOCALE_QUERY, matchLocale, type Locale } from "@terminus/i18n";
import { log, logErrorReporter, redactPath, requestContext, type ErrorReporter } from "./observability";

export type AppOptions = ProcedureOptions & {
  /** Origins allowed to send credentialed requests (cookies). */
  corsOrigins?: string[];
  /** The built web app (apps/web/dist) to serve on the same origin; API paths always win. */
  webDist?: string;
  /** Unexpected errors (500s) go here; default: logged. */
  reporter?: ErrorReporter;
  /** One JSON log line per request (the server turns it on; tests leave it off). */
  logRequests?: boolean;
  /** Cloudflare Turnstile on the public forms; default: none. */
  turnstile?: Turnstile;
};

/**
 * Endpoints MCP clients call from anywhere (including browser-based ones such as MCP Inspector): OAuth discovery,
 * registration, token, revocation, keys and `/mcp` itself. They answer any origin, without cookies.
 */
const PUBLIC_OAUTH_PATH = /^\/(?:\.well-known\/|mcp$|api\/auth\/(?:oauth2\/(?:token|register|revoke|introspect|userinfo)|jwks)$)/;

/** Per-request values: the procedure context, the request id, and an OAuth token's scopes on `/mcp`. */
type AppVariables = { ctx: Ctx; requestId: string; mcpScopes?: ReadonlySet<string> };

/** A DomainError as a JSON body: code and English message, and the reason (with params) the apps translate. */
const errorBody = (error: DomainError) => ({ code: error.code, message: error.message, ...(error.data ? { data: error.data } : {}) });

/** A worker that has not drained the outbox for this long is reported as stale by `/ready`. */
const WORKER_STALE_SECONDS = 120;

/**
 * The public site has one origin (`WEB_URL`). The tunnel also accepts `www` and plain http, and auth rejects those
 * before it sends mail. Navigation on those hosts goes to the canonical https origin. POST stays put: a redirect would
 * not change the browser's Origin, and webhooks must not be redirected. A missing forwarded protocol is not "http",
 * because the tunnel's own connection is always http.
 */
export function canonicalHostRedirect(request: Request, webUrl: string | undefined): Response | null {
  if (!webUrl) return null;
  let canonical: URL;
  try {
    canonical = new URL(webUrl);
  } catch {
    return null;
  }
  if (canonical.protocol !== "https:") return null;
  const hostHeader = (request.headers.get("x-forwarded-host") ?? request.headers.get("host"))?.split(",")[0]?.trim();
  if (!hostHeader) return null;
  const hostname = hostHeader.replace(/:\d+$/, "").toLowerCase();
  const onWww = hostname === `www.${canonical.hostname}`;
  const onApex = hostname === canonical.hostname;
  if (!onWww && !onApex) return null;
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (onApex && forwarded !== "http") return null;
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const dest = new URL(request.url);
  dest.protocol = "https:";
  dest.host = canonical.host;
  return new Response(null, { status: 308, headers: { location: dest.toString(), "cache-control": "no-cache" } });
}

export function createApp(
  db: Db,
  modules: TerminusModule[] = [],
  { corsOrigins = [], webDist, reporter = logErrorReporter, logRequests = false, turnstile, ...options }: AppOptions = {},
) {
  const { auth, secret, communitySlug, files } = options;
  const webUrl = options.webUrl ?? corsOrigins[0];
  const procedures = procedureContext(db, modules, { ...options, webUrl });
  const { router, realtime, settings, videos, videoSecret, brand: currentBrand, coursePurchase, newsletterSignup } = procedures;
  // What modules' public handlers (webhooks, public routes) may use.
  const moduleDeps: ModuleDeps = {
    db,
    sendEmail: auth?.sendEmail,
    webUrl,
    apiUrl: files?.baseUrl,
    communitySlug,
    issueSignInToken: auth ? (userId) => auth.issueSignInToken(userId) : undefined,
    realtime,
    secret,
  };
  const app = new Hono<{ Variables: AppVariables }>();
  // Procedure errors: expected ones (4xx) are part of the API; anything else is reported with the request id.
  const reportProcedureErrors = async ({ next, context, path }: { next: () => Promise<unknown>; context: Ctx & { requestId?: string }; path: readonly string[] }) => {
    try {
      return await next();
    } catch (error) {
      if (!(error instanceof ORPCError) || error.status >= 500) reporter.capture(error, { requestId: context.requestId, procedure: path.join(".") });
      throw error;
    }
  };
  const rpc = new RPCHandler(router, { clientInterceptors: [reportProcedureErrors] });
  const openapi = new OpenAPIHandler(router, { clientInterceptors: [reportProcedureErrors] });
  const generator = new OpenAPIGenerator({ schemaConverters: [new ZodToJsonSchemaConverter()] });

  app.use("*", async (c, next) => {
    const redirect = canonicalHostRedirect(c.req.raw, webUrl);
    if (redirect) return redirect;
    await next();
  });
  app.use("*", requestContext({ log: logRequests }));
  const credentialedCors = cors({ origin: (origin) => (corsOrigins.includes(origin) ? origin : null), credentials: true });
  const publicCors = cors({ origin: "*", allowHeaders: ["authorization", "content-type", "mcp-protocol-version", "mcp-session-id", "last-event-id"], exposeHeaders: ["www-authenticate", "mcp-session-id"] });
  app.use("*", (c, next) => (PUBLIC_OAUTH_PATH.test(c.req.path) && !corsOrigins.includes(c.req.header("origin") ?? "") ? publicCors(c, next) : credentialedCors(c, next)));
  // Liveness: the process answers. Readiness: it can reach the database. Monitors can also alert on `workers[].stale`
  // (the outbox worker's last drain); a stale worker does not make the API unready.
  app.get("/health", (c) => c.json({ ok: true }));
  app.get("/ready", async (c) => {
    try {
      await Promise.race([db.execute(sql`select 1`), Bun.sleep(3000).then(() => Promise.reject(new Error("database check timed out")))]);
    } catch (error) {
      reporter.capture(error, { requestId: c.get("requestId"), check: "ready" });
      return c.json({ ok: false, db: "unreachable" }, 503);
    }
    const workers = (await workerHeartbeats(db)).map((w) => ({ ...w, stale: w.ageSeconds > WORKER_STALE_SECONDS }));
    return c.json({ ok: true, db: "ok", workers });
  });

  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    const requestId = c.get("requestId");
    reporter.capture(error, { requestId, method: c.req.method, path: redactPath(c.req.path) });
    return c.json({ code: "INTERNAL_SERVER_ERROR", message: "Something went wrong", requestId }, 500);
  });

  // Email bounces and complaints (Amazon SNS for SES, Resend's signed webhooks): the addresses are not mailed again.
  app.post("/api/webhooks/email/ses", (c) => handleSesWebhook(db, c.req.raw, { store: settings }));
  app.post("/api/webhooks/email/resend", (c) => handleResendWebhook(db, c.req.raw, { store: settings }));

  // Provider callbacks use their own signatures and the untouched body, without session/API-key auth.
  for (const module of modules) {
    if (!module.webhook) continue;
    const webhook = module.webhook;
    app.post(`/api/webhooks/${module.id}/:communityId`, (c) =>
      webhook(c.req.raw, { ...moduleDeps, communityId: c.req.param("communityId") }),
    );
  }
  if (turnstile) {
    app.use("/api/*", async (c, next) => {
      if (needsCaptcha(c.req.method, c.req.path) && !(await turnstile.verify(c.req.header(CAPTCHA_HEADER), c.req.header(CLIENT_IP_HEADER)))) return c.json(CAPTCHA_FAILED, 403);
      return next();
    });
  }
  // Modules' unauthenticated routes (guest checkout, order status): each handler applies its own limits.
  for (const module of modules) {
    if (!module.publicRoutes) continue;
    const handle = module.publicRoutes;
    const prefix = `/api/public/${module.id}`;
    app.all(`${prefix}/*`, (c) => handle(c.req.raw, { ...moduleDeps, path: c.req.path.slice(prefix.length) || "/" }));
  }

  // Cloudflare Stream reports processing results here (signed with CF_STREAM_WEBHOOK_SECRET).
  app.post("/api/webhooks/video-stream", (c) => handleStreamWebhook(db, videos, c.req.raw));
  // A video's poster (outlines and lesson cards show it to anyone who sees the course; Stream's is signed per request).
  app.get("/api/videos/:videoId/thumbnail", async (c) => {
    const target = await videoThumbnailTarget(db, videos, c.req.param("videoId"));
    if (!target) return c.json({ code: "NOT_FOUND", message: "Thumbnail not found" }, 404);
    return new Response(null, { status: 302, headers: { location: target, "cache-control": "public, max-age=1800" } });
  });
  // Videos on the API's disk, through the signed link `videoPlayback` issued after its access check. Byte ranges, so
  // players can seek; an expired or forged link gets 403.
  app.get("/api/videos/stream/:token", async (c) => {
    const current = files ? await resolveStorage(files.storage) : null;
    const local = current?.name === "local" ? (current as LocalStorage) : null;
    const target = local && readVideoStreamToken(videoSecret, c.req.param("token"));
    if (!target) return c.json({ code: "FORBIDDEN", message: "Video link is invalid or expired" }, 403);
    const blob = local!.read(target.key);
    if (!(await blob.exists())) return c.json({ code: "NOT_FOUND", message: "Video not found" }, 404);
    const size = blob.size;
    const headers: Record<string, string> = {
      "content-type": target.contentType,
      "accept-ranges": "bytes",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "cross-origin",
    };
    const range = c.req.header("range")?.match(/^bytes=(\d*)-(\d*)$/);
    if (range && (range[1] || range[2])) {
      // `a-b`, `a-` (to the end) or `-n` (the last n bytes).
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start >= size || start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
      return new Response(blob.slice(start, end + 1), { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) } });
    }
    return new Response(blob, { headers: { ...headers, "content-length": String(size) } });
  });

  app.get("/api/v1/openapi.json", async (c) =>
    c.json(
      await generator.generate(router, {
        info: { title: `${(await currentBrand()).name} API`, version: "0.1.0" },
        servers: [{ url: "/api/v1" }],
        components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
        security: [{ bearer: [] }],
      }),
    ),
  );

  // OAuth 2.1 for MCP clients (MCP authorization spec 2025-06-18): protected resource metadata for `/mcp` (RFC 9728,
  // served by Better Auth's MCP plugin) and authorization server metadata (RFC 8414 / OIDC discovery) for the issuer
  // `<API>/api/auth`, at the root and path-inserted, as clients look in either place.
  if (auth?.mcpResource) {
    const authServer = auth.authServerMetadata!;
    const openId = auth.openIdConfiguration!;
    app.get("/.well-known/oauth-protected-resource", (c) => auth.handler(c.req.raw));
    app.get("/.well-known/oauth-protected-resource/*", (c) => auth.handler(c.req.raw));
    app.get("/.well-known/oauth-authorization-server", (c) => authServer(c.req.raw));
    app.get("/.well-known/oauth-authorization-server/api/auth", (c) => authServer(c.req.raw));
    app.get("/.well-known/openid-configuration", (c) => openId(c.req.raw));
    app.get("/.well-known/openid-configuration/api/auth", (c) => openId(c.req.raw));
    app.get("/api/auth/.well-known/openid-configuration", (c) => openId(c.req.raw));
  }

  if (auth) app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));

  // The deployment's brand for clients that do not get it injected into index.html (the mobile app, other front ends).
  // Everything in it is public: it is what the legal pages and page titles show.
  app.get("/api/public/brand", async (c) => c.json(await currentBrand(), 200, { "cache-control": "public, max-age=300" }));
  // Which "continue with Google / Apple" buttons the sign-in pages show: the providers whose credentials are complete.
  app.get("/api/public/sign-in-providers", async (c) => c.json(await signInProviders(settings), 200, { "cache-control": "no-cache" }));
  // The PWA manifest, from the same brand (the web build ships none, so one image serves any brand).
  app.get("/manifest.webmanifest", async (c) =>
    c.body(JSON.stringify(webManifest(await currentBrand())), 200, { "content-type": "application/manifest+json; charset=utf-8", "cache-control": "no-cache" }),
  );

  // The invite page asks this before anyone signs in; it reveals only the community name and whether the link works.
  app.get("/api/public/invites/:token", async (c) => c.json(await previewInvite(db, c.req.param("token"))));

  // The About page for visitors who are not signed in: only what the community shows the public (see `aboutCommunity`).
  app.get("/api/public/about", async (c) => {
    try {
      // The pinned top bar space is for members only.
      const { topBarSpaceId: _id, topBarSpace: _space, ...about } = await aboutCommunity(db, { slug: c.req.query("community") ?? communitySlug });
      return c.json(about);
    } catch (error) {
      if (error instanceof DomainError) return c.json(errorBody(error), 404);
      throw error;
    }
  });

  // Certificate verification (anyone with the link, no sign-in): only the names, the course, the community and the date.
  app.get("/api/public/certificates/:code", async (c) => {
    try {
      return c.json(await publicCertificate(db, c.req.param("code")));
    } catch (error) {
      if (error instanceof DomainError) return c.json(errorBody(error), 404);
      throw error;
    }
  });

  // Public course sales pages (no sign-in): courses whose sales page is on, outside secret spaces; outline titles and
  // lengths only, never lesson bodies or video URLs. `?community=<slug>` picks the community (default: the deployment's).
  const publicCommunity = async (slug: string | undefined) => {
    try {
      return await defaultCommunity(db, slug ?? communitySlug);
    } catch {
      throw new DomainError("NOT_FOUND", "Community not found");
    }
  };
  app.get("/api/public/courses", async (c) => {
    try {
      const community = await publicCommunity(c.req.query("community"));
      return c.json(await publicCourses(db, { communityId: community.id, provider: coursePurchase }), 200, { "cache-control": "public, max-age=60" });
    } catch (error) {
      if (error instanceof DomainError) return c.json(errorBody(error), 404);
      throw error;
    }
  });
  app.get("/api/public/courses/:slug", async (c) => {
    try {
      const community = await publicCommunity(c.req.query("community"));
      return c.json(await publicCourse(db, { communityId: community.id, slug: c.req.param("slug"), provider: coursePurchase }), 200, { "cache-control": "public, max-age=60" });
    } catch (error) {
      if (error instanceof DomainError) return c.json(errorBody(error), 404);
      throw error;
    }
  });

  // Public RSVP for free events whose hosts turned it on (no sign-in): the event's public page, an RSVP with a name and
  // an email (rate-limited per source address), and the guest's cancel link.
  const publicRoute = async (c: { json: (body: unknown, status?: 200 | 400 | 404 | 429) => Response }, run: () => Promise<unknown>) => {
    try {
      return c.json(await run());
    } catch (error) {
      if (error instanceof RateLimitedError) return c.json({ code: "TOO_MANY_REQUESTS", message: error.message }, 429);
      if (error instanceof DomainError) return c.json(errorBody(error), error.code === "BAD_REQUEST" ? 400 : 404);
      throw error;
    }
  };
  app.get("/api/public/events/:eventId", (c) => publicRoute(c, () => publicEvent(db, c.req.param("eventId"))));
  app.post("/api/public/events/:eventId/rsvp", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { name?: unknown; email?: unknown };
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 100) : "";
    const email = typeof body.email === "string" ? body.email.trim().slice(0, 255) : "";
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return c.json({ code: "BAD_REQUEST", message: "Name and a valid email are required" }, 400);
    const source = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip") || "direct";
    return publicRoute(c, () => publicRsvp(db, { eventId: c.req.param("eventId"), name, email, source }));
  });
  app.post("/api/public/event-guests/:token/cancel", (c) => publicRoute(c, () => cancelGuestRsvp(db, c.req.param("token"))));

  // The public site: whether sign-ups are open or go through the waitlist, and whether its form offers the newsletter, and the Turnstile
  // widget its forms need (if any).
  app.get("/api/public/site", async (c) => c.json({ launchMode: await launchModeOf(settings), newsletterSignup, turnstileSiteKey: turnstile?.siteKey ?? null }, 200, { "cache-control": "no-cache" }));

  const welcomeHeaders = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": WAITLIST_WELCOME_CSP, "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" };
  // Joining the waitlist: the landing page's plain HTML form (form-encoded, so it works without JavaScript) and the
  // apps (JSON). Every accepted post, including a filled trap (`website`, or the landing form's hidden `name`) and a suppressed address, gets a fresh
  // welcome-page token and the same answer. A trapped post is logged, not stored, and emails nobody. Errors stay on the page.
  app.post("/api/public/waitlist", async (c) => {
    const type = (c.req.header("content-type") ?? "").toLowerCase();
    const isForm = type.startsWith("application/x-www-form-urlencoded") || type.startsWith("multipart/form-data");
    const parsed: unknown = isForm ? await c.req.parseBody().catch(() => null) : await c.req.json().catch(() => null);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return c.json({ code: "BAD_REQUEST", message: "Send a JSON object or a form", reason: "invalid_body" }, 400);
    const body = parsed as Record<string, unknown>;
    const field = (key: string) => (typeof body[key] === "string" ? (body[key] as string).trim() : "");
    const brand = await currentBrand();
    const locale = matchLocale(field("locale")) ?? requestLocale(c, brand);
    const ref = cleanReferralCode(field("ref"));
    const welcome = (token: string) => `/api/public/waitlist/welcome/${token}`;
    const accepted = (token: string) => (isForm ? c.redirect(welcome(token), 303) : c.json({ ok: true, next: welcome(token) }, 202));
    const rejected = (state: "invalid_email" | "rate_limited", status: 400 | 429) => {
      if (!isForm) return c.json({ code: status === 429 ? "TOO_MANY_REQUESTS" : "BAD_REQUEST", reason: state }, status);
      const query = new URLSearchParams({ waitlist: state, [LOCALE_QUERY]: locale, ...(ref ? { ref } : {}) });
      return c.redirect(`/?${query}`, 303);
    };
    const client = waitlistClientOf({
      ip: c.req.header(CLIENT_IP_HEADER),
      header: (name) => c.req.header(name),
      timezone: field("timezone"),
      referer: field("referer"),
    });
    const trap = field("website") ? "website" : isForm && field("name") ? "name" : null;
    if (trap) {
      if (logRequests) log.info("waitlist bot blocked", { trap, ...client });
      return accepted(randomBytes(32).toString("base64url"));
    }
    const email = normalizeWaitlistEmail(field("email"));
    if (!email) return rejected("invalid_email", 400);
    if (turnstile && !(await turnstile.verify(isForm ? field(TURNSTILE_FIELD) : c.req.header(CAPTCHA_HEADER), c.req.header(CLIENT_IP_HEADER)))) {
      if (!isForm) return c.json(CAPTCHA_FAILED, 403);
      // The landing page runs no script, so its form gets the check as a page in between, which posts the same fields again.
      const fields = Object.entries(body).filter((e): e is [string, string] => typeof e[1] === "string" && e[0] !== TURNSTILE_FIELD && e[0] !== "referer");
      if (client.referer) fields.push(["referer", client.referer]);
      const html = waitlistChallengePage({ brand, locale, siteKey: turnstile.siteKey, actionPath: c.req.path, fields, failed: TURNSTILE_FIELD in body });
      return c.body(html, 200, { ...welcomeHeaders, "content-security-policy": WAITLIST_CHALLENGE_CSP });
    }
    const newsletter = body.newsletter === true || ["1", "on", "true"].includes(field("newsletter"));
    const source = Object.fromEntries(["referrer", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"].filter((k) => field(k)).map((k) => [k, field(k).slice(0, 300)]));
    try {
      const community = await publicCommunity(field("community") || undefined);
      const rateKey = waitlistRateKey({ ip: c.req.header(CLIENT_IP_HEADER), email });
      const { surveyToken } = await joinWaitlist(db, settings, { communityId: community.id, email, name: field("name") || null, locale, ref, newsletter: newsletterSignup && newsletter, source, client, rateKey });
      return accepted(surveyToken);
    } catch (error) {
      if (error instanceof DomainError && error.code === "TOO_MANY_REQUESTS") return rejected("rate_limited", 429);
      if (error instanceof DomainError && error.code === "BAD_REQUEST") return rejected("invalid_email", 400);
      // Sign-ups are open (no waitlist): the form sends people to sign up instead.
      if (error instanceof DomainError && error.reason === "WAITLIST_CLOSED" && isForm) return c.redirect(`/login?${new URLSearchParams({ mode: "signUp", [LOCALE_QUERY]: locale })}`, 303);
      if (error instanceof DomainError) return c.json(errorBody(error), 404);
      throw error;
    }
  });
  // The confirmation link: a page with a button while pending (POST confirms, then shows the place in line and the share link).
  const waitlistPage = async (c: Context, found: Awaited<ReturnType<typeof waitlistByToken>>) => {
    const brand = await currentBrand();
    const locale = matchLocale(found?.entry.locale) ?? requestLocale(c, brand);
    const open = (await launchModeOf(settings)) === "open";
    const html = waitlistStatusPage({ brand, locale, found, actionPath: c.req.path, siteBase: siteBase(brand, new URL(c.req.url).origin), open });
    return c.body(html, found ? 200 : 404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": WAITLIST_PAGE_CSP, "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" });
  };
  app.get("/api/public/waitlist/confirm/:token", async (c) => waitlistPage(c, await waitlistByToken(db, c.req.param("token"))));
  app.post("/api/public/waitlist/confirm/:token", async (c) => {
    const found = await confirmWaitlist(db, c.req.param("token"));
    return found ? c.redirect(c.req.path, 303) : waitlistPage(c, null);
  });
  // The two questions. An unknown step shows the first one; an unknown or expired token goes back to the site.
  const renderWelcome = async (c: Context, token: string, step: "source" | "goal" | "done", error: "choose" | "other" | null, attempt?: { foundVia: string; foundViaOther: string }, status: 200 | 400 = 200) => {
    const survey = await waitlistSurvey(db, token);
    if (!survey) return c.redirect("/?waitlist=sent", 303);
    const brand = await currentBrand();
    const locale = matchLocale(survey.locale) ?? requestLocale(c, brand);
    return c.body(waitlistWelcomePage({ brand, locale, survey, step, actionPath: c.req.path, error, attempt }), status, welcomeHeaders);
  };
  app.get("/api/public/waitlist/welcome/:token", async (c) => {
    const step = c.req.query("step");
    return renderWelcome(c, c.req.param("token"), step === "goal" || step === "done" ? step : "source", null);
  });
  app.post("/api/public/waitlist/welcome/:token", async (c) => {
    const token = c.req.param("token");
    const type = (c.req.header("content-type") ?? "").toLowerCase();
    const isForm = type.startsWith("application/x-www-form-urlencoded") || type.startsWith("multipart/form-data");
    const parsed: unknown = isForm ? await c.req.parseBody().catch(() => null) : await c.req.json().catch(() => null);
    const record = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    const field = (key: string) => {
      const value = record[key];
      const one = Array.isArray(value) ? value[0] : value;
      return typeof one === "string" ? one : "";
    };
    const step = field("step");
    // Sent by the page's script, not by a person.
    if (step === "timezone") {
      await saveWaitlistTimezone(db, token, field("timezone"));
      return c.body(null, 204);
    }
    if (step === "source") {
      const foundVia = field("foundVia");
      const foundViaOther = field("foundViaOther");
      const result = await saveWaitlistSurvey(db, token, { step: "source", foundVia, foundViaOther });
      if (result === "missing") return c.redirect("/?waitlist=sent", 303);
      if (result !== "ok") return renderWelcome(c, token, "source", result === "other" ? "other" : "choose", { foundVia, foundViaOther }, 400);
      return c.redirect(`${c.req.path}?step=goal`, 303);
    }
    if (step === "goal") {
      const result = await saveWaitlistSurvey(db, token, { step: "goal", goal: field("goal") });
      if (result === "missing") return c.redirect("/?waitlist=sent", 303);
      return c.redirect(`${c.req.path}?step=done`, 303);
    }
    return renderWelcome(c, token, "source", null);
  });

  // iCalendar feeds behind a member's secret token (calendar apps cannot sign in): their events, one space's, or one event (`?event=`, "add to calendar").
  app.get("/api/public/calendar/:token", async (c) => {
    try {
      const ics = await calendarFeedIcs(db, { token: c.req.param("token"), spaceId: c.req.query("space") || undefined, eventId: c.req.query("event") || undefined, webUrl });
      const headers: Record<string, string> = { "content-type": "text/calendar; charset=utf-8", "cache-control": "private, max-age=300" };
      if (c.req.query("event")) headers["content-disposition"] = 'inline; filename="event.ics"';
      return c.body(ics, 200, headers);
    } catch (error) {
      if (error instanceof DomainError) return c.json(errorBody(error), 404);
      throw error;
    }
  });

  // A signed link grants access to exactly one event, subject to the member's current access.
  app.get("/api/public/event-calendar/:token", async (c) => {
    const parsed = secret && readEventCalendarToken(secret, c.req.param("token"));
    if (!parsed) return c.json({ code: "NOT_FOUND", message: "Calendar not found" }, 404);
    try {
      const ics = await calendarFeedIcs(db, { ...parsed, webUrl });
      return c.body(ics, 200, { "content-type": "text/calendar; charset=utf-8", "cache-control": "private, max-age=300", "content-disposition": 'inline; filename="event.ics"' });
    } catch (error) {
      if (error instanceof DomainError) return c.json(errorBody(error), 404);
      throw error;
    }
  });

  // One-click unsubscribe from email links, without signing in: the signed token says who and which emails.
  const unsubscribeRoute = (run: (token: string) => Promise<unknown>) => async (c: { req: { param: (k: "token") => string }; json: (body: unknown, status?: 200 | 404) => Response }) => {
    if (!secret) return c.json({ code: "NOT_FOUND", message: "Unsubscribe links are not configured" }, 404);
    try {
      return c.json(await run(c.req.param("token")));
    } catch (error) {
      if (error instanceof DomainError) return c.json(errorBody(error), 404);
      throw error;
    }
  };
  app.get("/api/public/unsubscribe/:token", unsubscribeRoute((token) => previewUnsubscribe(db, secret!, token)));
  app.post("/api/public/unsubscribe/:token", unsubscribeRoute((token) => unsubscribe(db, secret!, token)));

  type Resolved = { viewer: Viewer; session?: Ctx["session"] };
  /** API keys (agents, integrations) via `Authorization: Bearer tk_...`; humans via Better Auth sessions. */
  async function resolveViewer(headers: Headers): Promise<Resolved | "banned" | null> {
    const header = headers.get("authorization");
    if (header?.startsWith("Bearer tk_")) {
      const viewer = await viewerFromApiKey(db, header.slice(7));
      return viewer && { viewer };
    }
    if (!auth) return null;
    const found = await auth.api.getSession({ headers });
    if (!found) return null;
    const user = { id: found.user.id, name: found.user.name, email: found.user.email, image: found.user.image ?? null };
    const actor = await auth.memberFor(found.session, user);
    if (actor.status === "banned") return "banned";
    if (actor.status !== "active" && actor.status !== "pending") return null;
    return {
      viewer: { id: actor.id, communityId: actor.communityId, kind: actor.kind, role: actor.role, status: actor.status },
      session: { id: found.session.id, user },
    };
  }

  /** Members waiting for join approval can only see and submit their request (and sign-up profile fields), or accept an invite link. */
  const PENDING_ALLOWED = new Set([
    "GET /rpc/me/get",
    "POST /rpc/me/get",
    "POST /rpc/join/status",
    "GET /rpc/join/status",
    "POST /rpc/join/apply",
    "POST /rpc/me/profile",
    "GET /rpc/me/profile",
    "POST /rpc/me/updateProfile",
    "POST /rpc/invites/accept",
    "GET /rpc/me/communities",
    "POST /rpc/me/communities",
    "POST /rpc/me/switchCommunity",
    "GET /rpc/me/accountDeletion",
    "POST /rpc/me/accountDeletion",
    "POST /rpc/me/deleteAccount",
    "POST /rpc/communities/join",
    "GET /api/v1/me",
    "GET /api/v1/join",
    "POST /api/v1/join",
    "GET /api/v1/me/profile",
    "PATCH /api/v1/me/profile",
    "POST /api/v1/invites/accept",
    "GET /api/v1/me/communities",
    "PUT /api/v1/me/active-community",
    "GET /api/v1/me/account-deletion",
    "POST /api/v1/me/account-deletion",
    "POST /api/v1/communities/join",
  ]);

  // Files: local storage receives signed PUTs here; every file is fetched here, after the access check of the context
  // it was uploaded for (S3 answers with a redirect to a short-lived signed URL). Images and files of private spaces,
  // chats and submissions are never reachable without access, whoever has the link.
  // The storage follows the settings center, so local or S3 is decided per request (`resolveStorage`).
  if (files) {
    {
      app.put("/files/upload/*", async (c) => {
        const current = await resolveStorage(files.storage);
        if (current.name !== "local") return c.json({ code: "NOT_FOUND", message: "Uploads go to the storage service" }, 404);
        const local = current as LocalStorage;
        const key = c.req.path.slice("/files/upload/".length);
        const signed = local.verifyPut(key, c.req.query());
        if (!signed) return c.json({ code: "FORBIDDEN", message: "Upload link is invalid or expired" }, 403);
        if ((c.req.header("content-type") ?? "").split(";")[0]!.trim().toLowerCase() !== signed.contentType) {
          return c.json({ code: "BAD_REQUEST", message: "Content-Type does not match the upload" }, 400);
        }
        // Bun.serve caps request bodies (maxRequestBodySize), so reading it whole is bounded.
        const tooLarge = () => c.json({ code: "PAYLOAD_TOO_LARGE", message: "File is larger than declared" }, 413);
        if (Number(c.req.header("content-length") ?? 0) > signed.size) return tooLarge();
        const body = await c.req.arrayBuffer();
        if (body.byteLength > signed.size) return tooLarge();
        if (body.byteLength !== signed.size) return c.json({ code: "BAD_REQUEST", message: "File size does not match the upload" }, 400);
        await local.write(key, body);
        return c.json({ ok: true });
      });
    }
    app.get("/files/*", async (c) => {
      const key = c.req.path.slice("/files/".length);
      const resolved = await resolveViewer(c.req.raw.headers);
      let row;
      try {
        row = await fileForViewer(db, resolved === "banned" ? null : (resolved?.viewer ?? null), key);
      } catch (error) {
        if (error instanceof DomainError) return c.json({ code: "NOT_FOUND", message: "File not found" }, 404);
        throw error;
      }
      // Images show in the page; SVG (which can carry script) only as a landing page image, which was sanitized on upload
      // (landing.uploadAsset). Any other SVG is a download.
      const image = isImageType(row.contentType) || (row.purpose === "page_image" && (LANDING_ASSET_TYPES as readonly string[]).includes(row.contentType));
      const inline = image || row.contentType === "application/pdf" || row.contentType.startsWith("video/") || row.contentType.startsWith("audio/");
      // Keys are never reused, so public files can be cached; private ones only by the reader's browser, briefly.
      const cache = row.public ? "public, max-age=86400" : "private, max-age=300";
      const storage = await resolveStorage(files.storage);
      const target = await storage.downloadUrl(row.key, { contentType: row.contentType, filename: row.filename, public: row.public, inline });
      if (target) return new Response(null, { status: 302, headers: { location: target, "cache-control": row.public ? cache : "private, no-store" } });
      if (!storage.read) return c.json({ code: "NOT_FOUND", message: "File not found" }, 404);
      const blob = storage.read(row.key);
      if (!(await blob.exists())) return c.json({ code: "NOT_FOUND", message: "File not found" }, 404);
      return new Response(blob, {
        headers: {
          "content-type": row.contentType,
          "content-length": String(blob.size),
          "content-disposition": contentDisposition(row.filename, inline),
          "cache-control": cache,
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
          "cross-origin-resource-policy": "same-site",
        },
      });
    });
  }

  const authenticate = createMiddleware<{ Variables: AppVariables }>(async (c, next) => {
    // RPC clients read errors in oRPC's envelope, so web and mobile can tell PENDING_APPROVAL and BANNED apart.
    const deny = (status: 401 | 403, code: string, message: string) =>
      c.req.path.startsWith("/rpc/") ? c.json({ json: { defined: false, code, status, message } }, status) : c.json({ code, message }, status);
    const resolved = await resolveViewer(c.req.raw.headers);
    if (!resolved) return deny(401, "UNAUTHORIZED", "Missing or invalid credentials");
    if (resolved === "banned") return deny(403, "BANNED", "You have been removed from this community");
    const { viewer, session } = resolved;
    if (viewer.status === "pending" && !PENDING_ALLOWED.has(`${c.req.method} ${c.req.path}`)) {
      return deny(403, "PENDING_APPROVAL", "Your request to join is waiting for approval");
    }
    // Online status: throttled, so almost every request skips the write.
    await touchLastSeen(db, viewer.id);
    // The request id rides along in the context, for error reports from procedures.
    // The apps send their active language; labels the API translates follow it (else the member's, else the community's).
    const locale = matchLocale(c.req.header("x-terminus-locale")) ?? undefined;
    // Procedures that ask for a human (`requireHuman`) check the browser's Turnstile token; API keys have no browser.
    const verifyHuman = turnstile && session ? () => turnstile.verify(c.req.header(CAPTCHA_HEADER), c.req.header(CLIENT_IP_HEADER)) : undefined;
    c.set("ctx", procedures.contextFor(viewer, { session, locale, verifyHuman, requestId: c.get("requestId") }));
    await next();
  });
  app.use("/rpc/*", authenticate);
  app.use("/api/v1/*", authenticate);

  /**
   * `/mcp` accepts API keys and sessions like the rest of the API, and OAuth 2.1 access tokens issued to MCP clients:
   * audience-bound JWTs whose grant (consent) still stands. Without valid credentials it answers 401 with
   * `WWW-Authenticate: Bearer resource_metadata=…`, which starts the client's OAuth flow.
   */
  const authenticateMcp = createMiddleware<{ Variables: AppVariables }>(async (c, next) => {
    const bearer = c.req.header("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!auth?.mcpResource || !bearer || bearer.startsWith("tk_")) {
      // API keys and sessions, as everywhere else; no credentials at all: the OAuth challenge.
      if (auth?.mcpResource && !bearer && !(await resolveViewer(c.req.raw.headers))) return auth.mcpChallenge("Authorization required");
      return authenticate(c, async () => {
        c.set("ctx", { ...c.get("ctx"), via: "mcp" });
        await next();
      });
    }
    const verified = await auth.verifyMcpToken(c.req.raw);
    if ("response" in verified) return verified.response;
    const userId = String(verified.claims.sub ?? "");
    const clientId = String(verified.claims.azp ?? verified.claims.client_id ?? "");
    const [user] = userId ? await db.select().from(schema.users).where(eq(schema.users.id, userId)) : [];
    // A revoked consent or a disabled app ends its tokens at once, before they expire.
    if (!user || !clientId || !(await oauthGrantActive(db, clientId, userId))) return auth.mcpChallenge("Access token has been revoked");
    const sessionUser = { id: user.id, name: user.name, email: user.email, image: user.image ?? null };
    const actor = await auth.memberForUser(sessionUser.id);
    if (!actor) return auth.mcpChallenge("No membership for this account");
    if (actor.status === "banned") return c.json({ code: "BANNED", message: "You have been removed from this community" }, 403);
    if (actor.status !== "active") return c.json({ code: "FORBIDDEN", message: "Your membership is not active" }, 403);
    const viewer: Viewer = { id: actor.id, communityId: actor.communityId, kind: actor.kind, role: actor.role, status: actor.status };
    // Admin scopes only count while the person is still an admin (they may have been demoted since consenting).
    const scopes = new Set(String(verified.claims.scope ?? "").split(/\s+/).filter((s) => s && (viewer.role === "admin" || !s.startsWith("admin:"))));
    await touchLastSeen(db, viewer.id);
    c.set("mcpScopes", scopes);
    c.set("ctx", procedures.contextFor(viewer, { via: "mcp", oauthClientId: clientId, requestId: c.get("requestId") }));
    await next();
  });
  app.use("/mcp", authenticateMcp);

  app.all("/rpc/*", async (c) => {
    const { matched, response } = await rpc.handle(c.req.raw, { prefix: "/rpc", context: c.get("ctx") });
    return matched ? c.newResponse(response.body, response) : c.notFound();
  });

  app.all("/api/v1/*", async (c) => {
    const { matched, response } = await openapi.handle(c.req.raw, { prefix: "/api/v1", context: c.get("ctx") });
    return matched ? c.newResponse(response.body, response) : c.notFound();
  });

  // MCP is the operator surface: agents (keys issued by admins) and human admins/moderators.
  // Members use the apps; they can still reach REST/RPC with their own session.
  app.all("/mcp", async (c) => {
    const { viewer } = c.get("ctx");
    if (viewer.kind === "human" && viewer.role === "member") {
      return c.json({ code: "FORBIDDEN", message: "MCP is available to admins, moderators and agents" }, 403);
    }
    const requestId = c.get("requestId");
    const scopes = c.get("mcpScopes");
    return handleMcp(router, c.req.raw, c.get("ctx"), (error, tool) => reporter.capture(error, { requestId, procedure: tool }), scopes);
  });

  // Server-side SEO for the public course pages (#35): sitemap, robots and per-page head tags in index.html.
  const seoCourses = async () => publicCourses(db, { communityId: (await publicCommunity(undefined)).id, provider: coursePurchase }).then((r) => r.items).catch((error) => {
      if (error instanceof DomainError) return [];
      throw error;
    });
  const seoCourse = async (slug: string) => {
    try {
      return await publicCourse(db, { communityId: (await publicCommunity(undefined)).id, slug, provider: coursePurchase });
    } catch (error) {
      if (error instanceof DomainError) return null;
      throw error;
    }
  };
  const seoModules = modules.flatMap((m) => (m.seo ? [m.seo] : []));
  const seoExtraPaths = async () => {
    if (!seoModules.length) return [];
    try {
      const communityId = (await publicCommunity(undefined)).id;
      const lists = await Promise.all(seoModules.map((s) => s.pages({ db, communityId, communitySlug })));
      return lists.flat().map((p) => p.path);
    } catch (error) {
      if (error instanceof DomainError) return [];
      throw error;
    }
  };
  const seoModulePages = seoModules.map((s) => ({
    prefix: s.prefix,
    page: async (p: string) => {
      try {
        return await s.page({ db, communityId: (await publicCommunity(undefined)).id, communitySlug, path: p });
      } catch (error) {
        if (error instanceof DomainError) return null;
        throw error;
      }
    },
  }));
  /** The deployment community's published landing pages by language (none when there is no community yet). */
  const publishedLandings = async () => {
    try {
      return await publishedLandingPages(db, (await publicCommunity(undefined)).id);
    } catch (error) {
      if (error instanceof DomainError) return new Map<Locale, never>();
      throw error;
    }
  };
  const landingHeaders = (preview: boolean) => ({
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": LANDING_CSP,
    "cache-control": preview ? "private, no-store" : "no-cache",
    vary: "Accept-Language, Cookie",
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    ...(preview ? { "x-robots-tag": "noindex, nofollow" } : {}),
  });
  /**
   * "/" for visitors who are not signed in: the published landing page in their language (`?lang=`, the language
   * cookie, Accept-Language), else in the brand's default language; without one, the web app as before. Signed-in people
   * always get the app. `?landing_preview=<versionId>` shows any saved version to the community's admins (noindex).
   * Null: serve the web app. With no page published anywhere this is one cheap lookup.
   */
  const landingResponse = async (c: Context): Promise<Response | null> => {
    const previewId = c.req.query("landing_preview");
    if (!previewId && !(await anyLandingPublished(db))) return null;
    const brand = await currentBrand();
    const url = new URL(c.req.url);
    const base = siteBase(brand, url.origin);
    const render = async (version: NonNullable<Awaited<ReturnType<typeof landingVersionById>>>, locale: Locale, published: Locale[], preview: boolean) => {
      const courses = await seoCourses();
      const state = c.req.query("waitlist");
      const html = renderLandingPage({
        version,
        brand,
        locale,
        courses,
        launchMode: await launchModeOf(settings),
        newsletterSignup,
        head: landingHead(base, brand, locale, published),
        waitlist: { state: state === "sent" || state === "invalid_email" || state === "rate_limited" ? state : null, ref: cleanReferralCode(c.req.query("ref")), source: waitlistSourceOf(url, c.req.header("referer")) },
        preview,
      });
      return c.req.method === "HEAD" ? c.body(null, 200, landingHeaders(preview)) : c.body(html, 200, landingHeaders(preview));
    };
    if (previewId) {
      const resolved = await resolveViewer(c.req.raw.headers);
      const admin = resolved && resolved !== "banned" && resolved.viewer.kind === "human" && resolved.viewer.role === "admin" && resolved.viewer.status === "active" ? resolved.viewer : null;
      const version = admin && (await landingVersionById(db, admin.communityId, previewId));
      return version ? render(version, matchLocale(version.locale) ?? brand.defaultLocale, [], true) : null;
    }
    if (auth && (await auth.api.getSession({ headers: c.req.raw.headers }).catch(() => null))) return null;
    const published = await publishedLandings();
    const locale = requestLocale(c, brand);
    const version = published.get(locale) ?? published.get(brand.defaultLocale);
    return version ? render(version, matchLocale(version.locale) ?? locale, [...published.keys()], false) : null;
  };
  app.get("/", async (c, next) => {
    let response: Response | null = null;
    try {
      response = await landingResponse(c);
    } catch (error) {
      // The landing page is an extra: if it cannot be built (the database is briefly unreachable), the app still loads.
      reporter.capture(error, { requestId: c.get("requestId"), path: "/", task: "landing page" });
    }
    return response ?? next();
  });
  const seoHeaders = (type: string) => ({ "content-type": type, "cache-control": "public, max-age=300" });
  app.get("/sitemap.xml", async (c) => {
    const b = await currentBrand();
    const base = siteBase(b, new URL(c.req.url).origin);
    const [courses, extraPaths, landing] = await Promise.all([seoCourses(), seoExtraPaths(), publishedLandings()]);
    return c.body(sitemapXml(base, courses.map((x) => x.slug), b, extraPaths, [...landing.keys()]), 200, seoHeaders("application/xml; charset=utf-8"));
  });
  // A robots.txt shipped in the web build wins.
  app.get("/robots.txt", async (c, next) => {
    if (webDist && existsSync(path.join(webDist, "robots.txt"))) return next();
    return c.body(robotsTxt(siteBase(await currentBrand(), new URL(c.req.url).origin)), 200, seoHeaders("text/plain; charset=utf-8"));
  });

  if (webDist) app.get("*", serveWeb(webDist, currentBrand, { pageMeta: coursePageMeta({ courses: seoCourses, course: seoCourse, modulePages: seoModulePages }) }));

  return app;
}
