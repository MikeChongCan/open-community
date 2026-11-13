import { Hono } from "hono";
import { cors } from "hono/cors";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { ORPCError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { OpenAPIGenerator } from "@orpc/openapi";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import type { Auth } from "@terminus/auth";
import {
  aboutCommunity,
  calendarFeedIcs,
  readEventCalendarToken,
  cancelGuestRsvp,
  contentDisposition,
  DomainError,
  fileForViewer,
  isImageType,
  publicCertificate,
  publicEvent,
  publicRsvp,
  RateLimitedError,
   InProcessRealtime,
  previewInvite,
  previewUnsubscribe,
  touchLastSeen,
  unsubscribe,
  viewerFromApiKey,
  workerHeartbeats,
  type Ai,
  type Ctx,
  type FilesDeps,
  type LocalStorage,
  type Realtime,
  type Viewer,
} from "@terminus/core";
import type { Db } from "@terminus/db";
import { sql } from "drizzle-orm";
import type { TerminusModule } from "@terminus/sdk";
import { composeRouter } from "./modules";
import { handleMcp } from "./mcp";
import { serveWeb } from "./static";
import { logErrorReporter, redactPath, requestContext, type ErrorReporter } from "./observability";

export type AppOptions = {
  /** Session auth for humans (web, mobile). Without it only API keys are accepted. */
  auth?: Auth;
  /** Origins allowed to send credentialed requests (cookies). */
  corsOrigins?: string[];
  /** Public URL of the web app, for links in emails. Defaults to the first CORS origin. */
  webUrl?: string;
  /** Live chat updates; in-process by default (one API process). */
  realtime?: Realtime;
  /** Verifies one-click unsubscribe links (the worker signs them with the same secret). */
  secret?: string;
  /** The community the public About page shows by default (as for sign-up); otherwise the oldest one. */
  communitySlug?: string;
  /** Embeddings and text generation for search, "问知了" and summaries; default: configured from the environment. */
  ai?: Ai;
  /** The built web app (apps/web/dist) to serve on the same origin; API paths always win. */
  webDist?: string;
  /** Unexpected errors (500s) go here; default: logged. */
  reporter?: ErrorReporter;
  /** One JSON log line per request (the server turns it on; tests leave it off). */
  logRequests?: boolean;
  /** File storage for uploads, and the API's public URL the files are served from (`/files/<key>`; see `fileUrl`). Without it uploads are off. */
  files?: FilesDeps;
};

/** A DomainError as a JSON body: code and English message, and the reason (with params) the apps translate. */
const errorBody = (error: DomainError) => ({ code: error.code, message: error.message, ...(error.data ? { data: error.data } : {}) });

/** A worker that has not drained the outbox for this long is reported as stale by `/ready`. */
const WORKER_STALE_SECONDS = 120;

export function createApp(
  db: Db,
  modules: TerminusModule[] = [],
  { auth, corsOrigins = [], webUrl = corsOrigins[0], realtime = new InProcessRealtime(), secret, communitySlug, ai, webDist, reporter = logErrorReporter, logRequests = false, files }: AppOptions = {},
) {
  const router = composeRouter(modules);
  const app = new Hono<{ Variables: { ctx: Ctx; requestId: string } }>();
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

  app.use("*", requestContext({ log: logRequests }));
  app.use("*", cors({ origin: (origin) => (corsOrigins.includes(origin) ? origin : null), credentials: true }));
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

  // Provider callbacks use their own signatures and the untouched body, without session/API-key auth.
  for (const module of modules) {
    if (!module.webhook) continue;
    const webhook = module.webhook;
    app.post(`/api/webhooks/${module.id}/:communityId`, (c) =>
      webhook(c.req.raw, { db, communityId: c.req.param("communityId") }),
    );
  }

  app.get("/api/v1/openapi.json", async (c) =>
    c.json(
      await generator.generate(router, {
        info: { title: "Terminus API", version: "0.1.0" },
        servers: [{ url: "/api/v1" }],
        components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
        security: [{ bearer: [] }],
      }),
    ),
  );

  if (auth) app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));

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
    "POST /rpc/communities/join",
    "GET /api/v1/me",
    "GET /api/v1/join",
    "POST /api/v1/join",
    "GET /api/v1/me/profile",
    "PATCH /api/v1/me/profile",
    "POST /api/v1/invites/accept",
    "GET /api/v1/me/communities",
    "PUT /api/v1/me/active-community",
    "POST /api/v1/communities/join",
  ]);

  // Files: local storage receives signed PUTs here; every file is fetched here, after the access check of the context
  // it was uploaded for (S3 answers with a redirect to a short-lived signed URL). Images and files of private spaces,
  // chats and submissions are never reachable without access, whoever has the link.
  if (files) {
    const local = files.storage.name === "local" ? (files.storage as LocalStorage) : null;
    if (local) {
      app.put("/files/upload/*", async (c) => {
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
      const inline = isImageType(row.contentType) || row.contentType === "application/pdf" || row.contentType.startsWith("video/") || row.contentType.startsWith("audio/");
      // Keys are never reused, so public files can be cached; private ones only by the reader's browser, briefly.
      const cache = row.public ? "public, max-age=86400" : "private, max-age=300";
      const target = await files.storage.downloadUrl(row.key, { contentType: row.contentType, filename: row.filename, public: row.public, inline });
      if (target) return new Response(null, { status: 302, headers: { location: target, "cache-control": row.public ? cache : "private, no-store" } });
      const blob = local!.read(row.key);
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

  const authenticate = createMiddleware<{ Variables: { ctx: Ctx; requestId: string } }>(async (c, next) => {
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
    c.set("ctx", { db, viewer, session, sendEmail: auth?.sendEmail, webUrl, secret, realtime, ai, files, requestId: c.get("requestId") } as Ctx);
    await next();
  });
  app.use("/rpc/*", authenticate);
  app.use("/api/v1/*", authenticate);
  app.use("/mcp", authenticate);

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
    return handleMcp(router, c.req.raw, c.get("ctx"), (error, tool) => reporter.capture(error, { requestId, procedure: tool }));
  });

  if (webDist) app.get("*", serveWeb(webDist));

  return app;
}
