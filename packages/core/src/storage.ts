import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { AwsClient } from "aws4fetch";
import { readSecret } from "@terminus/db";

/**
 * Where uploaded files live. Browsers upload straight to it with a short-lived signed PUT URL, so file bytes never
 * pass through procedures. S3-compatible storage (Cloudflare R2, AWS S3, MinIO) in production; a directory on the
 * API server's disk for development and single-server deploys (the API receives the PUT and serves the files).
 */
export interface FileStorage {
  readonly name: "s3" | "local";
  /** A URL the client PUTs the bytes to, with the headers it must send (they are part of the signature). */
  presignPut(key: string, file: { contentType: string; size: number }, expiresIn: number): Promise<{ url: string; headers: Record<string, string> }>;
  /** Size (and type, when the store keeps it) of a stored file; null when it is not there. */
  stat(key: string): Promise<{ size: number; contentType?: string } | null>;
  delete(key: string): Promise<void>;
  /** Where to send a reader who may fetch the file (a short-lived signed URL), or null to serve it from `read`. */
  downloadUrl(key: string, file: { contentType: string; filename: string; public: boolean; inline: boolean }): Promise<string | null>;
  /** Local storage only: the file's bytes. */
  read?(key: string): ReturnType<typeof Bun.file>;
}

/** Signed upload and download links stay valid this long (seconds). */
export const UPLOAD_URL_TTL = 15 * 60;
export const DOWNLOAD_URL_TTL = 5 * 60;

const safeKey = (key: string) => {
  if (!/^[a-z]+\/[0-9a-f-]{36}\/[0-9a-f-]{36}(\.[a-z0-9]{1,5})?$/.test(key)) throw new Error("Invalid storage key");
  return key;
};

export const contentDisposition = (filename: string, inline: boolean) =>
  `${inline ? "inline" : "attachment"}; filename="${filename.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(filename)}`;

// --- Local disk -----------------------------------------------------------------------------------

export type LocalStorage = FileStorage & {
  read(key: string): ReturnType<typeof Bun.file>;
  /** Checks a PUT to `/files/upload/<key>` against its signature; null when it is invalid or expired. */
  verifyPut(key: string, query: { exp?: string; sig?: string; type?: string; size?: string }): { contentType: string; size: number } | null;
  write(key: string, data: ArrayBuffer): Promise<void>;
};

/** Files in `dir`, uploaded to and served by the API at `<baseUrl>/files/…` (UPLOAD_DIR, default ./data/uploads). */
export function localStorage(opts: { dir: string; baseUrl: string; secret: string; now?: () => number }): LocalStorage {
  const now = opts.now ?? Date.now;
  const fileOf = (key: string) => path.join(opts.dir, safeKey(key));
  const sign = (key: string, contentType: string, size: number, exp: number) =>
    createHmac("sha256", opts.secret).update(`upload:${key}:${contentType}:${size}:${exp}`).digest("base64url");
  return {
    name: "local",
    async presignPut(key, file, expiresIn) {
      const exp = Math.floor(now() / 1000) + expiresIn;
      const q = new URLSearchParams({ type: file.contentType, size: String(file.size), exp: String(exp), sig: sign(key, file.contentType, file.size, exp) });
      return { url: `${opts.baseUrl}/files/upload/${safeKey(key)}?${q}`, headers: { "content-type": file.contentType } };
    },
    verifyPut(key, q) {
      const exp = Number(q.exp);
      const size = Number(q.size);
      if (!q.sig || !q.type || !Number.isInteger(exp) || !Number.isInteger(size) || exp < now() / 1000) return null;
      const expected = Buffer.from(sign(key, q.type, size, exp));
      const given = Buffer.from(q.sig);
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
      return { contentType: q.type, size };
    },
    async write(key, data) {
      const file = fileOf(key);
      await mkdir(path.dirname(file), { recursive: true });
      await Bun.write(file, data);
    },
    async stat(key) {
      const s = await stat(fileOf(key)).catch(() => null);
      return s?.isFile() ? { size: s.size } : null;
    },
    async delete(key) {
      await rm(fileOf(key), { force: true });
    },
    async downloadUrl() {
      return null;
    },
    read(key) {
      return Bun.file(fileOf(key));
    },
  };
}

// --- S3-compatible ---------------------------------------------------------------------------------

export type S3Options = {
  /** e.g. https://<account>.r2.cloudflarestorage.com, https://s3.eu-central-1.amazonaws.com, http://localhost:9000 */
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** `auto` for R2; the bucket's region for S3. */
  region?: string;
  /** Public base URL of the `public/` prefix (a CDN or the bucket's public domain); without it public files are signed too. */
  publicUrl?: string;
  fetch?: typeof fetch;
};

/** Path-style requests signed with AWS Signature V4 (aws4fetch). */
export function s3Storage(opts: S3Options): FileStorage {
  const client = new AwsClient({ accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey, service: "s3", region: opts.region ?? "auto" });
  const doFetch = opts.fetch ?? fetch;
  const objectUrl = (key: string) => `${opts.endpoint.replace(/\/$/, "")}/${opts.bucket}/${safeKey(key)}`;
  const send = async (method: "HEAD" | "DELETE", key: string) => doFetch(await client.sign(objectUrl(key), { method }));
  return {
    name: "s3",
    async presignPut(key, file, expiresIn) {
      const url = new URL(objectUrl(key));
      url.searchParams.set("X-Amz-Expires", String(expiresIn));
      // Content type and length are signed: the store refuses a different type or size.
      const headers = { "content-type": file.contentType, "content-length": String(file.size) };
      const signed = await client.sign(url.toString(), { method: "PUT", headers, aws: { signQuery: true, allHeaders: true } });
      return { url: signed.url, headers: { "content-type": file.contentType } };
    },
    async stat(key) {
      const res = await send("HEAD", key);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`S3 HEAD ${key}: ${res.status}`);
      return { size: Number(res.headers.get("content-length")), contentType: res.headers.get("content-type") ?? undefined };
    },
    async delete(key) {
      const res = await send("DELETE", key);
      if (!res.ok && res.status !== 404) throw new Error(`S3 DELETE ${key}: ${res.status}`);
    },
    async downloadUrl(key, file) {
      if (file.public && opts.publicUrl && key.startsWith("public/")) return `${opts.publicUrl.replace(/\/$/, "")}/${key}`;
      const url = new URL(objectUrl(key));
      url.searchParams.set("X-Amz-Expires", String(DOWNLOAD_URL_TTL));
      url.searchParams.set("response-content-type", file.contentType);
      url.searchParams.set("response-content-disposition", contentDisposition(file.filename, file.inline));
      return (await client.sign(url.toString(), { method: "GET", aws: { signQuery: true } })).url;
    },
  };
}

/**
 * STORAGE: `s3` (S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, optional S3_REGION and S3_PUBLIC_URL; the
 * keys may come from `NAME_FILE`) or `local` (UPLOAD_DIR). The default is s3 when S3_BUCKET is set, else local.
 */
export function storageFromEnv(opts: { baseUrl: string; secret: string }, env: Record<string, string | undefined> = process.env): FileStorage {
  const kind = env.STORAGE || (env.S3_BUCKET ? "s3" : "local");
  if (kind === "local") return localStorage({ dir: path.resolve(env.UPLOAD_DIR || "data/uploads"), baseUrl: opts.baseUrl, secret: opts.secret });
  if (kind !== "s3") throw new Error(`Unknown STORAGE "${kind}" (s3 or local)`);
  const accessKeyId = readSecret("S3_ACCESS_KEY_ID");
  const secretAccessKey = readSecret("S3_SECRET_ACCESS_KEY");
  if (!env.S3_ENDPOINT || !env.S3_BUCKET || !accessKeyId || !secretAccessKey) {
    throw new Error("STORAGE=s3 needs S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY (or their _FILE)");
  }
  return s3Storage({ endpoint: env.S3_ENDPOINT, bucket: env.S3_BUCKET, accessKeyId, secretAccessKey, region: env.S3_REGION, publicUrl: env.S3_PUBLIC_URL });
}
