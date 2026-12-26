import { createHmac, sign as rsaSign, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { readSecret, schema, type Db } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { audit } from "./audit";
import { assertImporter } from "./imports";
import { assertScope, findSpace, loadSpaceAccess } from "./permissions";
import { assertCourseEditor, lockError, loadLesson, loadReadableCourse, type LessonBlock } from "./courses";
import { readSignedToken, signedToken } from "./signed-token";
import { resolveStorage, UPLOAD_URL_TTL, type FileStorage, type LocalStorage } from "./storage";

const { videos, courseLessons } = schema;
export type VideoRow = typeof videos.$inferSelect;
export type VideoProvider = VideoRow["provider"];
export type VideoStatus = VideoRow["status"];

/**
 * Lesson video hosting (#38). A `VideoHost` keeps the bytes and hands out short-lived playback addresses; the core
 * keeps the `videos` rows and decides who may play what. Two hosts:
 * - Cloudflare Stream (VIDEO_PROVIDER=stream): browsers upload straight to Stream (tus), Stream transcodes to HLS and
 *   reports back (webhook, or a status check), and playback uses tokens signed with the account's signing key (RS256 JWT).
 * - Storage (VIDEO_PROVIDER=storage, the default): the deployment's FileStorage (S3-compatible such as R2, RustFS,
 *   SeaweedFS or MinIO, or the API's own disk). The uploaded file plays as it is (progressive mp4) through a signed GET
 *   (S3) or a signed `/api/videos/stream/<token>` link served by the API (local disk). No Cloudflare needed.
 * Playback addresses are issued only by `videoPlayback`, after the access check; they are never stored in content.
 */

/** Video files a host takes. */
export const VIDEO_TYPES = ["video/mp4", "video/quicktime", "video/webm", "video/x-m4v"];
const VIDEO_EXTENSIONS: Record<string, string> = { "video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm", "video/x-m4v": ".m4v" };
const GB = 1024 ** 3;
const MB = 1024 ** 2;
/** Playback addresses last at least an hour, longer for long videos (a token that expires mid-video stops it), at most six. */
export const PLAYBACK_TTL = 3600;
const playbackTtl = (durationSeconds: number | null) => Math.min(6 * 3600, Math.max(PLAYBACK_TTL, Math.ceil((durationSeconds ?? 0) * 1.5)));

/** How the browser sends the bytes: one signed PUT (storage), or tus chunks (Stream; resumable, any size). */
export type VideoUploadTicket =
  | { protocol: "put"; url: string; headers: Record<string, string> }
  | { protocol: "tus"; url: string; headers: Record<string, string>; chunkSize: number };

/** What a host knows about a video now. `durationSeconds`, `size`: when it knows them. */
export type VideoHostState = { status: VideoStatus; durationSeconds?: number | null; size?: number | null; error?: string | null; hasThumbnail?: boolean };

export type VideoPlayback = { kind: "hls" | "file"; url: string; contentType: string };

export interface VideoHost {
  readonly provider: VideoProvider;
  /** Largest file it takes (VIDEO_MAX_BYTES, capped by what the host can do). */
  readonly maxBytes: number;
  createUpload(input: { videoId: string; communityId: string; filename: string; contentType: string; size: number }): Promise<{ ref: string; upload: VideoUploadTicket }>;
  check(video: VideoRow): Promise<VideoHostState>;
  /** Copies a video from an address (imports). */
  ingest(input: { videoId: string; communityId: string; url: string; filename: string; contentType?: string; size?: number; fetch?: typeof fetch }): Promise<{ ref: string; state: VideoHostState; contentType?: string }>;
  playback(video: VideoRow, expiresIn: number): Promise<VideoPlayback>;
  /** A signed poster image address, when the host makes one. */
  thumbnail?(video: VideoRow, expiresIn: number): Promise<string | null>;
  remove(video: VideoRow): Promise<void>;
}

/** The configured host for new uploads, and every host that can play existing videos (a deployment may switch). */
export type VideoHosting = { primary: VideoHost; hosts: Partial<Record<VideoProvider, VideoHost>>; stream?: StreamVideoHost };

// --- Cloudflare Stream -------------------------------------------------------------------------------

const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64url");
/** Cloudflare hands out the signing key as base64 of a PEM (`pem`); a plain PEM works too. */
const pemOf = (key: string) => (key.includes("-----BEGIN") ? key : Buffer.from(key, "base64").toString("utf8"));

/**
 * A Stream signed playback token: an RS256 JWT for video `uid` signed with the account's signing key (Stream →
 * Signing keys), so playback needs no API call. Valid `expiresIn` seconds (`nbf` a minute back for clock skew).
 */
export function signStreamToken(opts: { keyId: string; privateKey: string; uid: string; expiresIn: number; now?: number }) {
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: opts.keyId, typ: "JWT" }));
  const payload = b64url(JSON.stringify({ sub: opts.uid, kid: opts.keyId, exp: now + opts.expiresIn, nbf: now - 60 }));
  const signature = rsaSign("RSA-SHA256", Buffer.from(`${header}.${payload}`), pemOf(opts.privateKey)).toString("base64url");
  return `${header}.${payload}.${signature}`;
}

/** Checks a Stream webhook's `Webhook-Signature: time=…,sig1=…` (HMAC-SHA256 of `time.body`), at most 5 minutes old. */
export function verifyStreamWebhook(secret: string, header: string | null, body: string, now = Date.now()) {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=", 2) as [string, string]));
  const time = Number(parts.time);
  if (!parts.sig1 || !Number.isFinite(time) || Math.abs(now / 1000 - time) > 300) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(`${parts.time}.${body}`).digest("hex"));
  const given = Buffer.from(parts.sig1);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export type StreamOptions = {
  accountId: string;
  apiToken: string;
  /** The account's customer subdomain code (`customer-<code>.cloudflarestream.com`), or that whole host. */
  customerCode: string;
  signingKeyId: string;
  /** The signing key's private key (PEM, or base64 of it as Cloudflare returns it). */
  signingKey: string;
  /** Verifies webhooks (Stream → Webhooks hands it out); without it the status is checked instead. */
  webhookSecret?: string;
  maxBytes?: number;
  fetch?: typeof fetch;
  now?: () => number;
};

/** A Stream video as the API (and the webhook) describes it. */
type StreamVideo = { uid?: string; readyToStream?: boolean; status?: { state?: string; errorReasonCode?: string; errorReasonText?: string }; duration?: number; size?: number; thumbnail?: string };

/** Stream's state in ours: pendingupload → uploading; downloading/queued/inprogress → processing; ready; error. */
export function streamState(v: StreamVideo): VideoHostState {
  const state = v.status?.state;
  const status: VideoStatus = state === "error" ? "error" : v.readyToStream || state === "ready" ? "ready" : state === "pendingupload" || !state ? "uploading" : "processing";
  const duration = typeof v.duration === "number" && v.duration > 0 ? Math.round(v.duration) : null;
  return {
    status,
    durationSeconds: duration,
    size: typeof v.size === "number" && v.size > 0 ? v.size : null,
    error: status === "error" ? (v.status?.errorReasonText || v.status?.errorReasonCode || "Stream could not process the video").slice(0, 500) : null,
    hasThumbnail: status === "ready",
  };
}

export type StreamVideoHost = VideoHost & { readonly webhookSecret?: string; verifyWebhook(header: string | null, body: string): boolean };

export function streamVideoHost(opts: StreamOptions): StreamVideoHost {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const api = `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}/stream`;
  const auth = { authorization: `Bearer ${opts.apiToken}` };
  const host = opts.customerCode.includes(".") ? opts.customerCode.replace(/^https?:\/\//, "").replace(/\/$/, "") : `customer-${opts.customerCode}.cloudflarestream.com`;
  const token = (uid: string, expiresIn: number) => signStreamToken({ keyId: opts.signingKeyId, privateKey: opts.signingKey, uid, expiresIn, now: now() });
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await doFetch(`${api}${path}`, { method, headers: { ...auth, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const json = (await res.json().catch(() => null)) as { success?: boolean; result?: T; errors?: { message?: string }[] } | null;
    if (!res.ok || !json?.success) throw new Error(`Stream ${method} ${path}: ${res.status} ${json?.errors?.map((e) => e.message).join("; ") ?? ""}`.trim());
    return json.result as T;
  };
  const meta = (s: string) => b64url(s).replace(/-/g, "+").replace(/_/g, "/");
  return {
    provider: "stream",
    // Stream takes files up to 30 GB.
    maxBytes: Math.min(opts.maxBytes ?? 30 * GB, 30 * GB),
    webhookSecret: opts.webhookSecret,
    async createUpload(input) {
      // A tus upload created for the browser (direct creator upload): it needs no token, and the video requires signed URLs.
      const metadata = [`name ${Buffer.from(input.filename).toString("base64")}`, "requiresignedurls", `maxdurationseconds ${Buffer.from("21600").toString("base64")}`, `videoid ${meta(input.videoId)}`];
      const res = await doFetch(`${api}?direct_user=true`, {
        method: "POST",
        headers: { ...auth, "tus-resumable": "1.0.0", "upload-length": String(input.size), "upload-metadata": metadata.join(",") },
      });
      const location = res.headers.get("location");
      const uid = res.headers.get("stream-media-id");
      if (!res.ok || !location || !uid) throw new Error(`Stream direct upload: ${res.status}`);
      // 50 MiB chunks (a multiple of 256 KiB, as Stream requires).
      return { ref: uid, upload: { protocol: "tus", url: location, headers: { "tus-resumable": "1.0.0" }, chunkSize: 50 * MB } };
    },
    async check(video) {
      if (!video.providerRef) return { status: "uploading" };
      return streamState(await call<StreamVideo>("GET", `/${video.providerRef}`));
    },
    async ingest(input) {
      // Stream fetches the file itself; nothing passes through this server.
      const v = await call<StreamVideo>("POST", "/copy", { url: input.url, meta: { name: input.filename, videoId: input.videoId }, requireSignedURLs: true });
      if (!v.uid) throw new Error("Stream copy returned no uid");
      return { ref: v.uid, state: streamState(v) };
    },
    async playback(video, expiresIn) {
      return { kind: "hls", url: `https://${host}/${token(video.providerRef, expiresIn)}/manifest/video.m3u8`, contentType: "application/vnd.apple.mpegurl" };
    },
    async thumbnail(video, expiresIn) {
      return video.providerRef ? `https://${host}/${token(video.providerRef, expiresIn)}/thumbnails/thumbnail.jpg` : null;
    },
    async remove(video) {
      if (!video.providerRef) return;
      const res = await doFetch(`${api}/${video.providerRef}`, { method: "DELETE", headers: auth });
      if (!res.ok && res.status !== 404) throw new Error(`Stream DELETE ${video.providerRef}: ${res.status}`);
    },
    verifyWebhook(header, body) {
      return !!opts.webhookSecret && verifyStreamWebhook(opts.webhookSecret, header, body, now());
    },
  };
}

// --- Storage (S3-compatible or local disk) ---------------------------------------------------------

const STREAM_PURPOSE = "video-stream";

/** A signed link to a video on the API's disk (`/api/videos/stream/<token>`), valid until `exp` (seconds). */
export function videoStreamToken(secret: string, file: { key: string; contentType: string }, exp: number) {
  return signedToken(secret, STREAM_PURPOSE, JSON.stringify({ k: file.key, t: file.contentType, e: exp }));
}

/** The file behind a stream link, or null when the link is forged or expired. */
export function readVideoStreamToken(secret: string, token: string, now = Date.now()): { key: string; contentType: string } | null {
  const payload = readSignedToken(secret, STREAM_PURPOSE, token);
  if (!payload) return null;
  try {
    const { k, t, e } = JSON.parse(payload) as { k?: unknown; t?: unknown; e?: unknown };
    if (typeof k !== "string" || typeof t !== "string" || typeof e !== "number" || e * 1000 < now) return null;
    return { key: k, contentType: t };
  } catch {
    return null;
  }
}

export type StorageVideoOptions = { storage: FileStorage; secret: string; maxBytes?: number; fetch?: typeof fetch; now?: () => number };

/**
 * Videos in the deployment's file storage, played as uploaded (mp4 plays progressively everywhere; no transcoding,
 * so upload web-ready H.264/AAC mp4). Duration and poster come from the uploader's browser.
 */
export function storageVideoHost(opts: StorageVideoOptions): VideoHost {
  const { storage } = opts;
  const now = opts.now ?? Date.now;
  const doFetch = opts.fetch ?? fetch;
  // The storage may follow the settings center (`settingsStorage`), so local or S3 is decided per call, not once.
  // The API's disk receives uploads in one request body (Bun caps those at 64 MB); S3 takes up to 5 GB in one PUT.
  const limit = (name: string) => {
    const cap = name === "local" ? 60 * MB : 5 * GB;
    return Math.min(opts.maxBytes ?? cap, cap);
  };
  const keyOf = (communityId: string, videoId: string, contentType: string) => `private/${communityId}/${videoId}${VIDEO_EXTENSIONS[contentType] ?? ".mp4"}`;
  return {
    provider: "storage",
    get maxBytes() {
      return limit(storage.name);
    },
    async createUpload(input) {
      const key = keyOf(input.communityId, input.videoId, input.contentType);
      const put = await storage.presignPut(key, { contentType: input.contentType, size: input.size }, UPLOAD_URL_TTL);
      return { ref: key, upload: { protocol: "put", url: put.url, headers: put.headers } };
    },
    async check(video) {
      if (!video.providerRef) return { status: "uploading" };
      const stored = await storage.stat(video.providerRef);
      if (!stored) return { status: "uploading" };
      if (video.size && stored.size !== video.size) return { status: "error", error: "The uploaded file does not match its declared size", size: stored.size };
      return { status: "ready", size: stored.size };
    },
    async ingest(input) {
      const current = await resolveStorage(storage);
      const local = current.name === "local" ? (current as LocalStorage) : null;
      const maxBytes = limit(current.name);
      const get = input.fetch ?? doFetch;
      const res = await get(input.url, { redirect: "follow" });
      if (!res.ok || !res.body) throw new DomainError("BAD_REQUEST", `Fetching the video failed: HTTP ${res.status}`, "VIDEO_FETCH_FAILED", { status: res.status });
      const served = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      const contentType = VIDEO_TYPES.includes(served) ? served : (input.contentType ?? served);
      if (!VIDEO_TYPES.includes(contentType)) {
        await res.body.cancel().catch(() => {});
        throw new DomainError("BAD_REQUEST", `Not a video this host takes (${contentType || "unknown type"})`, "VIDEO_TYPE_NOT_ALLOWED");
      }
      const declared = Number(res.headers.get("content-length"));
      const tooLarge = () => new DomainError("BAD_REQUEST", `The video is too large (at most ${Math.round(maxBytes / MB)} MB)`, "VIDEO_TOO_LARGE", { max: Math.round(maxBytes / MB) });
      if (Number.isFinite(declared) && declared > maxBytes) {
        await res.body.cancel().catch(() => {});
        throw tooLarge();
      }
      const key = keyOf(input.communityId, input.videoId, contentType);
      let size: number;
      if (local) {
        const data = await res.arrayBuffer();
        if (data.byteLength > maxBytes) throw tooLarge();
        await local.write(key, data);
        size = data.byteLength;
      } else if (Number.isFinite(declared) && declared > 0) {
        // Streamed to the bucket: the signed PUT carries the length the source declared.
        const put = await storage.presignPut(key, { contentType, size: declared }, UPLOAD_URL_TTL);
        const stored = await doFetch(put.url, { method: "PUT", headers: { ...put.headers, "content-length": String(declared) }, body: res.body, duplex: "half" } as RequestInit);
        if (!stored.ok) throw new Error(`Storing ${key} failed: ${stored.status}`);
        size = declared;
      } else {
        const data = new Uint8Array(await res.arrayBuffer());
        if (data.byteLength > maxBytes) throw tooLarge();
        const put = await storage.presignPut(key, { contentType, size: data.byteLength }, UPLOAD_URL_TTL);
        const stored = await doFetch(put.url, { method: "PUT", headers: put.headers, body: data });
        if (!stored.ok) throw new Error(`Storing ${key} failed: ${stored.status}`);
        size = data.byteLength;
      }
      return { ref: key, state: { status: "ready", size }, contentType };
    },
    async playback(video, expiresIn) {
      const signed = await storage.downloadUrl(video.providerRef, { contentType: video.contentType, filename: video.filename || "video.mp4", public: false, inline: true, expiresIn });
      if (signed) return { kind: "file", url: signed, contentType: video.contentType };
      // The API's disk: a signed same-origin link the API serves (with byte ranges, for seeking).
      const exp = Math.floor(now() / 1000) + expiresIn;
      return { kind: "file", url: `/api/videos/stream/${videoStreamToken(opts.secret, { key: video.providerRef, contentType: video.contentType }, exp)}`, contentType: video.contentType };
    },
    async remove(video) {
      if (video.providerRef) await storage.delete(video.providerRef);
    },
  };
}

/**
 * VIDEO_PROVIDER: `storage` (default; the deployment's FileStorage, see STORAGE) or `stream` (Cloudflare Stream:
 * CF_STREAM_ACCOUNT_ID, CF_STREAM_API_TOKEN, CF_STREAM_CUSTOMER_CODE, CF_STREAM_SIGNING_KEY_ID, CF_STREAM_SIGNING_KEY,
 * optional CF_STREAM_WEBHOOK_SECRET; the secrets may come from `NAME_FILE`). VIDEO_MAX_BYTES caps uploads. Videos
 * already on the other host keep playing when its settings are still there.
 */
export function videoHostingFromEnv(opts: { storage: FileStorage; secret: string }, env: Record<string, string | undefined> = process.env): VideoHosting {
  const maxBytes = env.VIDEO_MAX_BYTES ? Number(env.VIDEO_MAX_BYTES) : undefined;
  const storageHost = storageVideoHost({ storage: opts.storage, secret: opts.secret, maxBytes });
  const kind = env.VIDEO_PROVIDER || "storage";
  if (kind !== "storage" && kind !== "stream") throw new Error(`Unknown VIDEO_PROVIDER "${kind}" (storage or stream)`);
  const secret = (name: string) => (env === process.env ? readSecret(name) : env[name]);
  const apiToken = secret("CF_STREAM_API_TOKEN");
  const signingKey = secret("CF_STREAM_SIGNING_KEY");
  const configured = !!(env.CF_STREAM_ACCOUNT_ID && apiToken && env.CF_STREAM_CUSTOMER_CODE && env.CF_STREAM_SIGNING_KEY_ID && signingKey);
  if (kind === "stream" && !configured) {
    throw new Error("VIDEO_PROVIDER=stream needs CF_STREAM_ACCOUNT_ID, CF_STREAM_API_TOKEN, CF_STREAM_CUSTOMER_CODE, CF_STREAM_SIGNING_KEY_ID and CF_STREAM_SIGNING_KEY (or their _FILE)");
  }
  const stream = configured
    ? streamVideoHost({
        accountId: env.CF_STREAM_ACCOUNT_ID!,
        apiToken: apiToken!,
        customerCode: env.CF_STREAM_CUSTOMER_CODE!,
        signingKeyId: env.CF_STREAM_SIGNING_KEY_ID!,
        signingKey: signingKey!,
        webhookSecret: secret("CF_STREAM_WEBHOOK_SECRET") ?? undefined,
        maxBytes,
      })
    : undefined;
  return { primary: kind === "stream" ? stream! : storageHost, hosts: { storage: storageHost, ...(stream ? { stream } : {}) }, stream };
}

// --- Videos in the core ------------------------------------------------------------------------------

function hostingOf(ctx: Ctx) {
  if (!ctx.videos) throw new DomainError("BAD_REQUEST", "Video hosting is not configured", "VIDEO_HOSTING_NOT_CONFIGURED");
  return ctx.videos;
}

function hostFor(hosting: VideoHosting, video: VideoRow) {
  const host = hosting.hosts[video.provider];
  if (!host) throw new DomainError("BAD_REQUEST", `This video is on ${video.provider === "stream" ? "Cloudflare Stream" : "storage"}, which is not configured`, "VIDEO_HOST_NOT_CONFIGURED");
  return host;
}

export function presentVideo(row: VideoRow) {
  return {
    id: row.id,
    spaceId: row.spaceId,
    provider: row.provider,
    status: row.status,
    filename: row.filename,
    contentType: row.contentType,
    size: row.size,
    durationSeconds: row.durationSeconds,
    thumbnailUrl: row.thumbnailUrl,
    error: row.error,
    createdAt: row.createdAt,
    readyAt: row.readyAt,
  };
}

async function videoRow(db: Db, communityId: string, videoId: string) {
  const [row] = await db.select().from(videos).where(and(eq(videos.id, videoId), eq(videos.communityId, communityId)));
  if (!row) throw new DomainError("NOT_FOUND", "Video not found", "VIDEO_NOT_FOUND");
  return row;
}

/** The thumbnail address the API serves for a Stream video (signed on each request; a poster is not secret). */
export const streamThumbnailPath = (videoId: string) => `/api/videos/${videoId}/thumbnail`;

/**
 * Records what the host knows. The first time a video is ready its length and poster go into the lesson blocks that
 * show it and have none (and the lesson's thumbnail when it has none), quietly (facts about the file, not edits).
 */
export async function applyVideoState(db: Db, video: VideoRow, state: VideoHostState) {
  const becameReady = state.status === "ready" && video.status !== "ready";
  const thumbnailUrl = video.thumbnailUrl ?? (state.hasThumbnail && video.provider === "stream" ? streamThumbnailPath(video.id) : null);
  const [updated] = await db
    .update(videos)
    .set({
      status: state.status,
      durationSeconds: state.durationSeconds ?? video.durationSeconds,
      size: state.size ?? video.size,
      error: state.status === "error" ? (state.error ?? "Processing failed") : null,
      thumbnailUrl,
      readyAt: becameReady ? new Date() : video.readyAt,
    })
    .where(eq(videos.id, video.id))
    .returning();
  if (updated && updated.status === "ready") await backfillLessons(db, updated);
  return updated ?? video;
}

/** Fills empty durations of the blocks showing `video`, and empty lesson thumbnails, in its course. */
async function backfillLessons(db: Db, video: VideoRow) {
  if (!video.durationSeconds && !video.thumbnailUrl) return;
  const lessons = await db
    .select()
    .from(courseLessons)
    .where(and(eq(courseLessons.courseId, video.spaceId), sql`${courseLessons.blocks} @> ${JSON.stringify([{ videoId: video.id }])}::jsonb`));
  for (const lesson of lessons) {
    let changed = false;
    const blocks = lesson.blocks.map((b) => {
      if (b.type !== "video" || b.videoId !== video.id || b.durationSeconds || !video.durationSeconds) return b;
      changed = true;
      return { ...b, durationSeconds: video.durationSeconds };
    });
    const thumbnailUrl = lesson.thumbnailUrl ?? video.thumbnailUrl;
    if (!changed && thumbnailUrl === lesson.thumbnailUrl) continue;
    // Compare-and-set on the stored blocks, keeping the edit time: an edit in between wins.
    await db
      .update(courseLessons)
      .set({ blocks, thumbnailUrl, updatedAt: sql`${courseLessons.updatedAt}` })
      .where(and(eq(courseLessons.id, lesson.id), sql`${courseLessons.blocks} = ${JSON.stringify(lesson.blocks)}::jsonb`));
  }
}

/** Asks the host about a video still uploading or processing and records the answer. */
export async function refreshVideo(db: Db, hosting: VideoHosting, video: VideoRow) {
  if (video.status === "ready" || video.status === "error" || !video.providerRef) return video;
  const host = hosting.hosts[video.provider];
  if (!host) return video;
  const state = await host.check(video);
  // Storage: the bytes are there or not; a missing upload stays `uploading` until the browser says it finished.
  if (state.status === video.status && !state.durationSeconds) return video;
  return applyVideoState(db, video, state);
}

/** Videos still processing on Stream are checked every few minutes when no webhook is configured (the API runs it). */
export async function refreshProcessingVideos(db: Db, hosting: VideoHosting, now = new Date()) {
  const rows = await db
    .select()
    .from(videos)
    .where(and(eq(videos.provider, "stream"), inArray(videos.status, ["uploading", "processing"]), sql`${videos.createdAt} > ${new Date(now.getTime() - 7 * 86_400_000)}`))
    .limit(200);
  let changed = 0;
  for (const row of rows) {
    const after = await refreshVideo(db, hosting, row).catch(() => row);
    if (after.status !== row.status) changed++;
  }
  return changed;
}

function checkVideoFile(host: VideoHost, file: { contentType: string; size: number }) {
  const contentType = file.contentType.split(";")[0]!.trim().toLowerCase();
  if (!VIDEO_TYPES.includes(contentType)) throw new DomainError("BAD_REQUEST", "Upload an MP4, MOV or WebM video", "VIDEO_TYPE_NOT_ALLOWED");
  if (file.size > host.maxBytes) throw new DomainError("BAD_REQUEST", `The video is too large (at most ${Math.round(host.maxBytes / MB)} MB)`, "VIDEO_TOO_LARGE", { max: Math.round(host.maxBytes / MB) });
  return contentType;
}

const cleanFilename = (name: string) => name.replace(/[\\/\u0000-\u001f]/g, "_").trim().slice(0, 200) || "video.mp4";

/**
 * Starts a lesson video upload (those who edit the course): records the video in the course and returns where the
 * browser sends the bytes (a signed PUT to storage, or a tus upload on Stream). Then `completeVideoUpload`.
 */
export async function createVideoUpload(ctx: Ctx, input: { courseId: string; filename: string; contentType: string; size: number }) {
  const hosting = hostingOf(ctx);
  const host = hosting.primary;
  const access = await loadReadableCourse(ctx, input.courseId);
  assertCourseEditor(ctx, access, "courses.write");
  const contentType = checkVideoFile(host, input);
  const id = Bun.randomUUIDv7();
  const filename = cleanFilename(input.filename);
  const { ref, upload } = await host.createUpload({ videoId: id, communityId: ctx.viewer.communityId, filename, contentType, size: input.size });
  const row = await ctx.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(videos)
      .values({ id, communityId: ctx.viewer.communityId, spaceId: access.space.id, ownerId: ctx.viewer.id, provider: host.provider, providerRef: ref, filename, contentType, size: input.size })
      .returning();
    await audit(ctx, tx, "videos.create", "video", id, { courseId: access.space.id, provider: host.provider, size: input.size });
    return created!;
  });
  return { video: presentVideo(row), upload, expiresAt: new Date(Date.now() + UPLOAD_URL_TTL * 1000) };
}

/** A video of a course the viewer edits. */
async function editableVideo(ctx: Ctx, videoId: string) {
  const row = await videoRow(ctx.db, ctx.viewer.communityId, videoId);
  const access = await loadReadableCourse(ctx, row.spaceId).catch(() => {
    throw new DomainError("NOT_FOUND", "Video not found", "VIDEO_NOT_FOUND");
  });
  assertCourseEditor(ctx, access, "courses.write");
  return row;
}

/**
 * The browser finished sending the bytes. Storage checks they arrived (then the video is ready; the browser's reading
 * of the length and a poster image it uploaded as a `cover` are kept); Stream starts processing (ready comes later).
 */
export async function completeVideoUpload(ctx: Ctx, input: { videoId: string; durationSeconds?: number | null; thumbnailUrl?: string | null }) {
  const hosting = hostingOf(ctx);
  const row = await editableVideo(ctx, input.videoId);
  if (row.status === "ready" || row.status === "error") return presentVideo(row);
  const state = await hostFor(hosting, row).check(row);
  if (state.status === "uploading" && row.provider === "storage") throw new DomainError("BAD_REQUEST", "The video has not been uploaded yet", "VIDEO_NOT_UPLOADED_YET");
  const browserDuration = input.durationSeconds && input.durationSeconds > 0 && input.durationSeconds <= 100_000 ? Math.round(input.durationSeconds) : null;
  const facts = { durationSeconds: row.durationSeconds ?? browserDuration, thumbnailUrl: row.thumbnailUrl ?? input.thumbnailUrl ?? null };
  if (facts.durationSeconds !== row.durationSeconds || facts.thumbnailUrl !== row.thumbnailUrl) await ctx.db.update(videos).set(facts).where(eq(videos.id, row.id));
  const updated = await applyVideoState(ctx.db, { ...row, ...facts }, { ...state, status: state.status === "uploading" ? "processing" : state.status });
  return presentVideo(updated);
}

/** A video's processing state for those who edit its course (checked with the host while it is not ready yet). */
export async function getVideo(ctx: Ctx, videoId: string) {
  const hosting = hostingOf(ctx);
  const row = await editableVideo(ctx, videoId);
  return presentVideo(await refreshVideo(ctx.db, hosting, row).catch(() => row));
}

/**
 * May the viewer play this video? A course video: through a lesson that shows it and is open to them (a paid course
 * needs a purchase or a grant, except free previews; drip, sequence and quiz gates apply), or, without a lesson, the
 * course itself must be theirs to take. Any other space's video: whoever can read the space. Refusals are the
 * course's lock (403) or NOT_FOUND.
 */
async function assertCanPlay(ctx: Ctx, video: VideoRow, lessonId?: string) {
  const space = await findSpace(ctx, video.spaceId);
  if (!space) throw new DomainError("NOT_FOUND", "Video not found", "VIDEO_NOT_FOUND");
  if (space.type !== "course") {
    await loadSpaceAccess(ctx, space.id);
    assertScope(ctx, "posts.read", space.id);
    return;
  }
  if (lessonId) {
    const { access, item } = await loadLesson(ctx, lessonId, "courses.read");
    if (item.lesson.courseId !== video.spaceId || !JSON.stringify(item.lesson.blocks).includes(video.id)) throw new DomainError("NOT_FOUND", "Video not found", "VIDEO_NOT_FOUND");
    if (item.lock && !access.teaches) throw lockError(item.lock);
    return;
  }
  assertScope(ctx, "courses.read", space.id);
  const access = await loadReadableCourse(ctx, space.id);
  if (!access.granted) throw lockError(access.lock ?? { kind: "private" });
}

/**
 * Where to play a video: a short-lived address (an hour, longer for long videos) issued after the access check. Stream
 * gives an HLS manifest with a signed token; storage the file itself through a signed link. Clients ask for it right
 * before playing and again when it expires; it is never put into content.
 */
export async function videoPlayback(ctx: Ctx, input: { videoId: string; lessonId?: string }) {
  const hosting = hostingOf(ctx);
  let row = await videoRow(ctx.db, ctx.viewer.communityId, input.videoId);
  await assertCanPlay(ctx, row, input.lessonId);
  if (row.status !== "ready") row = await refreshVideo(ctx.db, hosting, row).catch(() => row);
  if (row.status !== "ready") throw new DomainError("CONFLICT", "The video is still being processed", "VIDEO_NOT_READY");
  const expiresIn = playbackTtl(row.durationSeconds);
  const playback = await hostFor(hosting, row).playback(row, expiresIn);
  return {
    videoId: row.id,
    ...playback,
    expiresAt: new Date(Date.now() + expiresIn * 1000),
    durationSeconds: row.durationSeconds,
    thumbnailUrl: row.thumbnailUrl,
  };
}

/** The poster behind `/api/videos/<id>/thumbnail` (no sign-in: posters show on outlines and cards), or null. */
export async function videoThumbnailTarget(db: Db, hosting: VideoHosting | undefined, videoId: string) {
  if (!hosting || !/^[0-9a-f-]{36}$/i.test(videoId)) return null;
  const [row] = await db.select().from(videos).where(eq(videos.id, videoId));
  if (!row || row.status !== "ready") return null;
  if (row.thumbnailUrl && row.thumbnailUrl !== streamThumbnailPath(row.id)) return row.thumbnailUrl;
  return (await hosting.hosts[row.provider]?.thumbnail?.(row, PLAYBACK_TTL)) ?? null;
}

/** A Stream webhook (POST /api/webhooks/video-stream): the signed body is the video's new state. */
export async function handleStreamWebhook(db: Db, hosting: VideoHosting | undefined, request: Request) {
  const stream = hosting?.stream;
  if (!stream?.webhookSecret) return new Response("Stream webhooks are not configured", { status: 404 });
  const body = await request.text();
  if (!stream.verifyWebhook(request.headers.get("webhook-signature"), body)) return new Response("Invalid signature", { status: 401 });
  let payload: StreamVideo;
  try {
    payload = JSON.parse(body) as StreamVideo;
  } catch {
    return new Response("Invalid body", { status: 400 });
  }
  if (!payload.uid) return new Response("ok");
  const [row] = await db.select().from(videos).where(and(eq(videos.provider, "stream"), eq(videos.providerRef, payload.uid)));
  if (row) await applyVideoState(db, row, streamState(payload));
  return new Response("ok");
}

/**
 * The hosted videos a lesson's blocks show, with their state (players wait for `ready`; editors see progress).
 * Ones that are missing are left out.
 */
export async function lessonVideos(db: Db, courseId: string, blocks: LessonBlock[]) {
  const ids = [...new Set(blocks.flatMap((b) => (b.type === "video" && b.videoId ? [b.videoId] : [])))];
  if (!ids.length) return [];
  const rows = await db.select().from(videos).where(and(inArray(videos.id, ids), eq(videos.spaceId, courseId)));
  return rows.map((r) => ({ id: r.id, status: r.status, durationSeconds: r.durationSeconds, thumbnailUrl: r.thumbnailUrl }));
}

/**
 * Checks the hosted videos lesson blocks point at (they must be this course's) and that every video block has a
 * source; fills empty durations from the videos, and returns a thumbnail for a lesson that has none.
 */
export async function withVideoFacts(db: Db, courseId: string, blocks: LessonBlock[]) {
  for (const b of blocks) {
    if (b.type === "video" && !b.videoId && !b.url.trim()) throw new DomainError("BAD_REQUEST", "A video block needs a link or an uploaded video", "VIDEO_BLOCK_NEEDS_SOURCE");
  }
  const ids = [...new Set(blocks.flatMap((b) => (b.type === "video" && b.videoId ? [b.videoId] : [])))];
  if (!ids.length) return { blocks, thumbnailUrl: null };
  const rows = await db.select().from(videos).where(and(inArray(videos.id, ids), eq(videos.spaceId, courseId)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of ids) if (!byId.has(id)) throw new DomainError("BAD_REQUEST", "That video is not part of this course", "VIDEO_NOT_IN_COURSE");
  const filled = blocks.map((b) => {
    if (b.type !== "video" || !b.videoId) return b;
    const v = byId.get(b.videoId)!;
    return { ...b, url: "", durationSeconds: b.durationSeconds ?? v.durationSeconds ?? null };
  });
  return { blocks: filled, thumbnailUrl: rows.find((r) => r.status === "ready" && r.thumbnailUrl)?.thumbnailUrl ?? null };
}

/**
 * Copies a video from an address into the configured host (importers, `import.write`), for a space: a course, or the
 * space of the post that showed it. The same address in the same space is copied once (a rerun returns the copy).
 * Too large or not a video: refused with the reason (VIDEO_TOO_LARGE, VIDEO_TYPE_NOT_ALLOWED).
 */
export async function importVideo(ctx: Ctx, input: { spaceId: string; url: string; filename?: string; contentType?: string; size?: number; durationSeconds?: number | null; fetch?: typeof fetch }) {
  assertImporter(ctx);
  const hosting = hostingOf(ctx);
  const host = hosting.primary;
  const space = await findSpace(ctx, input.spaceId);
  if (!space) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  const [existing] = await ctx.db
    .select()
    .from(videos)
    .where(and(eq(videos.communityId, ctx.viewer.communityId), eq(videos.spaceId, space.id), eq(videos.sourceUrl, input.url)));
  if (existing && existing.status !== "error") return presentVideo(existing);
  if (input.size && input.size > host.maxBytes) throw new DomainError("BAD_REQUEST", `The video is too large (at most ${Math.round(host.maxBytes / MB)} MB)`, "VIDEO_TOO_LARGE", { max: Math.round(host.maxBytes / MB) });
  const id = existing?.id ?? Bun.randomUUIDv7();
  const filename = cleanFilename(input.filename ?? decodeURIComponent(new URL(input.url).pathname.split("/").pop() || "video.mp4"));
  const { ref, state, contentType } = await host.ingest({ videoId: id, communityId: ctx.viewer.communityId, url: input.url, filename, contentType: input.contentType, size: input.size, fetch: input.fetch });
  const durationSeconds = state.durationSeconds ?? (input.durationSeconds && input.durationSeconds > 0 ? Math.round(input.durationSeconds) : null);
  const values = {
    communityId: ctx.viewer.communityId,
    spaceId: space.id,
    ownerId: ctx.viewer.id,
    provider: host.provider,
    providerRef: ref,
    status: state.status,
    filename,
    contentType: contentType ?? input.contentType ?? "video/mp4",
    size: state.size ?? input.size ?? null,
    durationSeconds,
    thumbnailUrl: state.hasThumbnail && host.provider === "stream" ? streamThumbnailPath(id) : null,
    error: state.error ?? null,
    sourceUrl: input.url,
    readyAt: state.status === "ready" ? new Date() : null,
  };
  const row = await ctx.db.transaction(async (tx) => {
    const [saved] = existing
      ? await tx.update(videos).set(values).where(eq(videos.id, id)).returning()
      : await tx.insert(videos).values({ id, ...values }).returning();
    await audit(ctx, tx, "video.imported", "video", id, { spaceId: space.id, provider: host.provider, size: values.size });
    return saved!;
  });
  return presentVideo(row);
}
