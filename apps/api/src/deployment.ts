import { createAuth } from "@terminus/auth";
import { deploymentBrand, mailerFromEnv, redisFromEnv, redisRateLimit, settingsBrand, settingsFor, settingsStorage, videoHostingFromEnv } from "@terminus/core";
import { createDb, readSecret } from "@terminus/db";
import { log } from "./observability";
import type { ProcedureOptions } from "./procedures";

export const webOrigins = () => (process.env.WEB_ORIGINS ?? "http://localhost:5173,http://localhost:8081").split(",").map((s) => s.trim());
export const webUrl = () => process.env.WEB_URL ?? webOrigins()[0];

/** Signs sessions and unsubscribe links; API and worker must share it. */
export function authSecret() {
  const secret = readSecret("BETTER_AUTH_SECRET");
  if (!secret && process.env.NODE_ENV === "production") throw new Error("BETTER_AUTH_SECRET is required in production");
  return secret ?? "dev-only-4f8a1c9e7b2d6053a1e9c4b7f2d8e6a0-not-for-production";
}

/**
 * OAuth 2.1 for MCP clients (issue #43) on `<BETTER_AUTH_URL>/mcp`, with the web app's sign-in and consent pages. MCP
 * requires an HTTPS resource URL (plain HTTP only on localhost); MCP_OAUTH=0 turns it off.
 */
function mcpOAuthOptions(publicUrl: string) {
  if (process.env.MCP_OAUTH === "0") return undefined;
  const url = new URL(publicUrl);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    log.info("mcp oauth disabled: BETTER_AUTH_URL is not https", { url: publicUrl });
    return undefined;
  }
  const resource = `${publicUrl.replace(/\/$/, "")}/mcp`;
  return { resource, loginPage: `${webUrl()}/oauth/login`, consentPage: `${webUrl()}/oauth/consent` };
}

/**
 * The deployment's services, configured from the environment: database, auth, mail, file storage, videos, realtime,
 * settings and brand. The API server and the admin CLI build them the same way, so a procedure the CLI calls sees what
 * it would see over HTTP.
 */
export function deploymentServices(port = Number(process.env.PORT ?? 3000)) {
  const db = createDb();
  const secret = authSecret();
  const mail = mailerFromEnv(db, undefined, webUrl());
  const publicUrl = process.env.BETTER_AUTH_URL ?? `http://localhost:${port}`;
  const communitySlug = process.env.COMMUNITY_SLUG;
  // Uploads: S3-compatible storage when a bucket is set (or STORAGE=s3), else files on this server's disk (UPLOAD_DIR).
  // Environment variables win; otherwise admins configure it in the settings center, and changes apply without a restart.
  const settings = settingsFor(db);
  const files = { storage: settingsStorage({ store: settings, baseUrl: publicUrl, secret }), baseUrl: publicUrl };
  // Lesson videos: the file storage by default, Cloudflare Stream with VIDEO_PROVIDER=stream (see videoHostingFromEnv).
  const videos = videoHostingFromEnv({ storage: files.storage, secret });
  // With REDIS_URL, live chat events and sign-in rate limits are shared by every API process (required for more than one).
  const redis = redisFromEnv();
  const auth = createAuth({
    db,
    baseURL: publicUrl,
    secret,
    trustedOrigins: [...webOrigins(), "terminus://"],
    communitySlug,
    sendEmail: mail.sendEmail,
    rateLimit: { storage: redis && redisRateLimit(redis) },
    mcp: mcpOAuthOptions(publicUrl),
  });
  // The brand: BRAND_* variables > the settings center's brand section > the neutral default, resolved per request.
  const brandEnv = { ...process.env, WEB_URL: webUrl() };
  const procedureOptions = { auth, webUrl: webUrl(), secret, communitySlug, files, videos, brand: () => settingsBrand(settings, brandEnv), settings } satisfies ProcedureOptions;
  return { db, mail, redis, auth, files, videos, settings, brand: deploymentBrand(brandEnv), procedureOptions };
}
