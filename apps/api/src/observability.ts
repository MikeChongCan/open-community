import { hostname } from "node:os";
import { createMiddleware } from "hono/factory";
import { readSecret } from "@terminus/db";

/**
 * Logs, request ids and error reporting for the API and the worker. Logs are one JSON object per line (stdout; errors on
 * stderr) so a log collector can index them. Request logs carry method, path, status, duration and request id only: no
 * query strings, bodies, cookies or headers, and secret tokens in public paths are masked.
 */

type Level = "info" | "warn" | "error";

function write(level: Level, msg: string, fields: Record<string, unknown> = {}) {
  const line = JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields });
  if (level === "error") console.error(line);
  else console.log(line);
}

export const log = {
  info: (msg: string, fields?: Record<string, unknown>) => write("info", msg, fields),
  warn: (msg: string, fields?: Record<string, unknown>) => write("warn", msg, fields),
  error: (msg: string, fields?: Record<string, unknown>) => write("error", msg, fields),
};

export function serializeError(error: unknown) {
  if (error instanceof Error) return { name: error.name, message: error.message, stack: error.stack };
  return { name: "NonError", message: String(error) };
}

/** Paths whose last segment is a secret (invite, calendar, unsubscribe, guest and waitlist links; password reset). */
const SECRET_PATHS = [/^(\/api\/public\/(?:invites|calendar|unsubscribe|event-guests|certificates|waitlist\/confirm|waitlist\/welcome)\/)[^/]+/, /^(\/api\/auth\/reset-password\/)[^/]+/];

export function redactPath(path: string) {
  for (const re of SECRET_PATHS) path = path.replace(re, "$1:token");
  return path;
}

/** An incoming `X-Request-Id` (from a proxy) is kept when it looks like an id; otherwise a new one is made. */
export function requestIdFrom(header: string | undefined) {
  return header && /^[\w.:-]{1,128}$/.test(header) ? header : crypto.randomUUID();
}

/** Liveness and readiness probes are logged only when they fail. */
const QUIET = new Set(["/health", "/ready"]);

/**
 * Gives every request an id (`c.get("requestId")`, echoed in the `X-Request-Id` response header) and, with `log` on, writes one
 * line per request when it finishes.
 */
export const requestContext = (opts: { log: boolean }) =>
  createMiddleware<{ Variables: { requestId: string } }>(async (c, next) => {
    const requestId = requestIdFrom(c.req.header("x-request-id"));
    c.set("requestId", requestId);
    const start = performance.now();
    await next();
    try {
      c.res.headers.set("x-request-id", requestId);
    } catch {
      // Responses passed through from fetch() have immutable headers.
      c.res = new Response(c.res.body, c.res);
      c.res.headers.set("x-request-id", requestId);
    }
    if (!opts.log || (QUIET.has(c.req.path) && c.res.status < 400)) return;
    write(c.res.status >= 500 ? "error" : "info", "request", {
      requestId,
      method: c.req.method,
      path: redactPath(c.req.path),
      status: c.res.status,
      durationMs: Math.round((performance.now() - start) * 10) / 10,
    });
  });

export type ErrorContext = Record<string, string | number | undefined>;

/** Where unexpected errors go: always the log, plus Sentry when SENTRY_DSN is set. */
export type ErrorReporter = {
  capture(error: unknown, context?: ErrorContext): void;
  /** Waits (up to `timeoutMs`) for reports still being sent, e.g. before the process exits. */
  flush(timeoutMs?: number): Promise<void>;
};

/** Logs errors only (development, tests, or no SENTRY_DSN). */
export const logErrorReporter: ErrorReporter = {
  capture: (error, context) => log.error("error", { ...context, error: serializeError(error) }),
  flush: async () => {},
};

/** SENTRY_DSN (or a file in SENTRY_DSN_FILE) set: errors are also sent to Sentry; otherwise they are only logged. */
export function errorReporterFromEnv(source: "api" | "worker"): ErrorReporter {
  const dsn = readSecret("SENTRY_DSN");
  if (!dsn) return logErrorReporter;
  return sentryReporter(dsn, {
    source,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || "development",
    release: process.env.SENTRY_RELEASE || undefined,
  });
}

/** V8 stack lines as Sentry frames, oldest call first. */
function stackFrames(stack: string | undefined) {
  const frames: { function?: string; filename: string; lineno: number; colno: number; in_app: boolean }[] = [];
  for (const line of stack?.split("\n") ?? []) {
    const m = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line);
    if (!m) continue;
    frames.push({ function: m[1], filename: m[2]!, lineno: Number(m[3]), colno: Number(m[4]), in_app: !m[2]!.includes("node_modules") });
  }
  return frames.reverse();
}

/**
 * Sends errors to Sentry with its HTTP envelope endpoint (no SDK): exception type, message and stack, the environment and
 * release, and the context given (request id, method, path, procedure or worker task). Nothing from the request body,
 * cookies or headers. Sending never throws; failures are logged.
 */
export function sentryReporter(dsn: string, opts: { source: string; environment: string; release?: string }): ErrorReporter {
  const url = new URL(dsn);
  const projectId = url.pathname.split("/").filter(Boolean).pop();
  const prefix = url.pathname.slice(0, url.pathname.lastIndexOf("/"));
  const endpoint = `${url.protocol}//${url.host}${prefix}/api/${projectId}/envelope/`;
  const auth = `Sentry sentry_version=7, sentry_key=${url.username}, sentry_client=terminus/0.1`;
  const pending = new Set<Promise<void>>();

  function send(error: unknown, context: ErrorContext) {
    const e = error instanceof Error ? error : new Error(String(error));
    const eventId = crypto.randomUUID().replaceAll("-", "");
    const event = {
      event_id: eventId,
      timestamp: Date.now() / 1000,
      platform: "javascript",
      level: "error",
      logger: opts.source,
      server_name: hostname(),
      environment: opts.environment,
      release: opts.release,
      tags: { source: opts.source, ...(typeof context.task === "string" ? { task: context.task } : {}) },
      extra: context,
      exception: { values: [{ type: e.name, value: e.message, stacktrace: { frames: stackFrames(e.stack) } }] },
    };
    const body = [JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() }), JSON.stringify({ type: "event" }), JSON.stringify(event)].join("\n");
    const p = fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-sentry-envelope", "x-sentry-auth": auth },
      body,
      signal: AbortSignal.timeout(5000),
    })
      .then((res) => {
        if (!res.ok) log.warn("sentry rejected an error report", { status: res.status });
      })
      .catch((err) => log.warn("sentry unreachable", { error: serializeError(err).message }))
      .finally(() => pending.delete(p));
    pending.add(p);
  }

  return {
    capture(error, context = {}) {
      logErrorReporter.capture(error, context);
      // Bounded, so an error storm cannot pile up requests.
      if (pending.size < 50) send(error, context);
    },
    async flush(timeoutMs = 2000) {
      await Promise.race([Promise.allSettled([...pending]), Bun.sleep(timeoutMs)]);
    },
  };
}

/** Unhandled rejections are reported and the process keeps running; an uncaught exception is reported, then the process exits. */
export function reportProcessErrors(reporter: ErrorReporter) {
  process.on("unhandledRejection", (reason) => reporter.capture(reason, { kind: "unhandledRejection" }));
  process.on("uncaughtException", (error) => {
    reporter.capture(error, { kind: "uncaughtException" });
    void reporter.flush().finally(() => process.exit(1));
  });
}

/** Loopback and private (RFC 1918, unique-local, link-local) addresses: a reverse proxy on this host or network. */
const PRIVATE = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|f[cd][0-9a-f]{2}:|fe80:|::ffff:(127|10|192\.168)\.)/i;

/**
 * The client's address for per-client rate limits: the connection's peer, or, when the peer is a proxy on a private
 * network (Yoho, Docker), the address that proxy appended last to X-Forwarded-For. Earlier entries can be forged by the client.
 */
export function clientAddress(peer: string | undefined, forwardedFor: string | null | undefined) {
  if (peer && !PRIVATE.test(peer)) return peer;
  const hops = (forwardedFor ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return hops.at(-1) ?? peer ?? null;
}
