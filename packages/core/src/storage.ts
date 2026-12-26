import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { AwsClient } from "aws4fetch";
import type { Ctx } from "./context";
import { assertSettingsAdmin, envValue, sectionDefs, settingsStoreOf, type SettingsStore } from "./settings";

/**
 * Where uploaded files live. Browsers upload straight to it with a short-lived signed PUT URL, so file bytes never
 * pass through procedures. S3-compatible storage (RustFS, SeaweedFS, MinIO, Cloudflare R2, AWS S3) in production; a
 * directory on the API server's disk for development and single-server deploys (the API receives the PUT and serves
 * the files).
 */
export interface FileStorage {
  readonly name: "s3" | "local";
  /** A URL the client PUTs the bytes to, with the headers it must send (they are part of the signature). */
  presignPut(key: string, file: { contentType: string; size: number }, expiresIn: number): Promise<{ url: string; headers: Record<string, string> }>;
  /** Size (and type, when the store keeps it) of a stored file; null when it is not there. */
  stat(key: string): Promise<{ size: number; contentType?: string } | null>;
  delete(key: string): Promise<void>;
  /**
   * Where to send a reader who may fetch the file (a short-lived signed URL, valid `expiresIn` seconds, default
   * DOWNLOAD_URL_TTL), or null to serve it from `read`.
   */
  downloadUrl(key: string, file: { contentType: string; filename: string; public: boolean; inline: boolean; expiresIn?: number }): Promise<string | null>;
  /** Local storage only: the file's bytes. */
  read?(key: string): ReturnType<typeof Bun.file>;
  /** Server-side write (connectivity probe, migration, imports). */
  put?(key: string, data: Uint8Array | ArrayBuffer, contentType: string): Promise<void>;
  /** Server-side read: the bytes, or null when the file is not there. */
  get?(key: string): Promise<Uint8Array | null>;
  /** Storage that follows the settings center: the adapter currently in use (see `settingsStorage`). */
  resolve?(): Promise<FileStorage>;
}

/** Signed upload and download links stay valid this long (seconds). */
export const UPLOAD_URL_TTL = 15 * 60;
export const DOWNLOAD_URL_TTL = 5 * 60;

const KEY_RE = /^[a-z]+\/[0-9a-f-]{36}\/[0-9a-f-]{36}(\.[a-z0-9]{1,5})?$/;
/** `<prefix>/<uuid>/<uuid>[.ext]`: upload keys (`public/…`, `private/…`) and probe keys (`probe/…`). */
export const isStorageKey = (key: string) => KEY_RE.test(key);
const safeKey = (key: string) => {
  if (!isStorageKey(key)) throw new Error("Invalid storage key");
  return key;
};

export const contentDisposition = (filename: string, inline: boolean) =>
  `${inline ? "inline" : "attachment"}; filename="${filename.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(filename)}`;

const toBytes = (data: Uint8Array | ArrayBuffer) => (data instanceof Uint8Array ? data : new Uint8Array(data));

// --- Local disk -----------------------------------------------------------------------------------

export type LocalStorage = FileStorage & {
  readonly name: "local";
  read(key: string): ReturnType<typeof Bun.file>;
  /** Checks a PUT to `/files/upload/<key>` against its signature; null when it is invalid or expired. */
  verifyPut(key: string, query: { exp?: string; sig?: string; type?: string; size?: string }): { contentType: string; size: number } | null;
  write(key: string, data: ArrayBuffer): Promise<void>;
  put(key: string, data: Uint8Array | ArrayBuffer, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
};

/** Files in `dir`, uploaded to and served by the API at `<baseUrl>/files/…` (UPLOAD_DIR, default ./data/uploads). */
export function localStorage(opts: { dir: string; baseUrl: string; secret: string; now?: () => number }): LocalStorage {
  const now = opts.now ?? Date.now;
  const fileOf = (key: string) => path.join(opts.dir, safeKey(key));
  const sign = (key: string, contentType: string, size: number, exp: number) =>
    createHmac("sha256", opts.secret).update(`upload:${key}:${contentType}:${size}:${exp}`).digest("base64url");
  const write = async (key: string, data: Uint8Array | ArrayBuffer) => {
    const file = fileOf(key);
    await mkdir(path.dirname(file), { recursive: true });
    await Bun.write(file, data);
  };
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
    write,
    put: (key, data) => write(key, data),
    async get(key) {
      const file = Bun.file(fileOf(key));
      if (!(await file.exists())) return null;
      return new Uint8Array(await file.arrayBuffer());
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
  /** e.g. http://rustfs:9000, http://seaweedfs:8333, https://<account>.r2.cloudflarestorage.com, https://s3.eu-central-1.amazonaws.com */
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** The bucket's region (default `us-east-1`, which RustFS, SeaweedFS and MinIO accept); `auto` for R2. */
  region?: string;
  /**
   * Path-style addressing, `<endpoint>/<bucket>/<key>` (default; RustFS, SeaweedFS, MinIO, R2). Off: virtual-hosted,
   * `<scheme>://<bucket>.<endpoint host>/<key>` (AWS S3 buckets, some CDNs).
   */
  forcePathStyle?: boolean;
  /** Public base URL of the `public/` prefix (a CDN or the bucket's public domain); without it public files are signed too. */
  publicUrl?: string;
  fetch?: typeof fetch;
};

export type S3Storage = FileStorage & {
  readonly name: "s3";
  /** The object's unsigned URL (path-style or virtual-hosted), e.g. for a CORS preflight. */
  objectUrl(key: string): string;
  put(key: string, data: Uint8Array | ArrayBuffer, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
};

/** The S3 error code (`NoSuchBucket`, `AccessDenied`, `SignatureDoesNotMatch`…) of a failed response, when it has one. */
async function s3Error(res: Response, what: string) {
  const body = await res.text().catch(() => "");
  const code = /<Code>([^<]{1,80})<\/Code>/.exec(body)?.[1];
  return new Error(`S3 ${what}: ${res.status}${code ? ` ${code}` : ""}`);
}

/** Requests signed with AWS Signature V4 (aws4fetch). */
export function s3Storage(opts: S3Options): S3Storage {
  const region = opts.region || "us-east-1";
  const client = new AwsClient({ accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey, service: "s3", region });
  const doFetch = opts.fetch ?? fetch;
  const endpoint = new URL(opts.endpoint);
  const basePath = endpoint.pathname.replace(/\/+$/, "");
  const objectUrl = (key: string) =>
    opts.forcePathStyle === false
      ? `${endpoint.protocol}//${opts.bucket}.${endpoint.host}${basePath}/${safeKey(key)}`
      : `${endpoint.protocol}//${endpoint.host}${basePath}/${opts.bucket}/${safeKey(key)}`;
  const send = async (method: "HEAD" | "DELETE" | "GET", key: string) => doFetch(await client.sign(objectUrl(key), { method }));
  return {
    name: "s3",
    objectUrl,
    async presignPut(key, file, expiresIn) {
      const url = new URL(objectUrl(key));
      url.searchParams.set("X-Amz-Expires", String(expiresIn));
      // Content type and length are signed: the store refuses a different type or size.
      const headers = { "content-type": file.contentType, "content-length": String(file.size) };
      const signed = await client.sign(url.toString(), { method: "PUT", headers, aws: { signQuery: true, allHeaders: true } });
      return { url: signed.url, headers: { "content-type": file.contentType } };
    },
    async put(key, data, contentType) {
      const res = await doFetch(await client.sign(objectUrl(key), { method: "PUT", headers: { "content-type": contentType }, body: toBytes(data) }));
      if (!res.ok) throw await s3Error(res, `PUT ${key}`);
      await res.arrayBuffer().catch(() => undefined);
    },
    async get(key) {
      const res = await send("GET", key);
      if (res.status === 404) return null;
      if (!res.ok) throw await s3Error(res, `GET ${key}`);
      return new Uint8Array(await res.arrayBuffer());
    },
    async stat(key) {
      const res = await send("HEAD", key);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`S3 HEAD ${key}: ${res.status}`);
      return { size: Number(res.headers.get("content-length")), contentType: res.headers.get("content-type") ?? undefined };
    },
    async delete(key) {
      const res = await send("DELETE", key);
      if (!res.ok && res.status !== 404) throw await s3Error(res, `DELETE ${key}`);
    },
    async downloadUrl(key, file) {
      if (file.public && opts.publicUrl && key.startsWith("public/")) return `${opts.publicUrl.replace(/\/$/, "")}/${key}`;
      const url = new URL(objectUrl(key));
      url.searchParams.set("X-Amz-Expires", String(file.expiresIn ?? DOWNLOAD_URL_TTL));
      url.searchParams.set("response-content-type", file.contentType);
      url.searchParams.set("response-content-disposition", contentDisposition(file.filename, file.inline));
      return (await client.sign(url.toString(), { method: "GET", aws: { signQuery: true } })).url;
    },
  };
}

// --- Configuration -------------------------------------------------------------------------------

type Env = Record<string, string | undefined>;

/** Resolved `storage.*` settings, as `SettingsStore.values("storage")` returns them. */
export type StorageConfig = Record<string, string | undefined>;
export type StorageBuildOptions = { baseUrl: string; secret: string; /** Local driver's directory (UPLOAD_DIR; default data/uploads). */ uploadDir?: string };

/** `storage.driver`, or s3 when a bucket is set, else local. */
export const storageDriver = (cfg: StorageConfig): string => cfg["storage.driver"] || (cfg["storage.s3Bucket"] ? "s3" : "local");

/** The storage settings from the environment alone (with their defaults), without the settings center's database. */
export function envStorageConfig(env: Env = process.env): StorageConfig {
  const out: StorageConfig = {};
  for (const def of sectionDefs("storage")) out[def.key] = envValue(env, def.env) || def.default;
  return out;
}

/** Local or S3 storage from resolved settings (see `settings.ts`, section `storage`). Throws when s3 is incomplete. */
export function storageFromConfig(cfg: StorageConfig, opts: StorageBuildOptions & { fetch?: typeof fetch }): LocalStorage | S3Storage {
  const kind = storageDriver(cfg);
  if (kind === "local") return localStorage({ dir: path.resolve(opts.uploadDir || "data/uploads"), baseUrl: opts.baseUrl, secret: opts.secret });
  if (kind !== "s3") throw new Error(`Unknown storage driver "${kind}" (s3 or local)`);
  const endpoint = cfg["storage.s3Endpoint"];
  const bucket = cfg["storage.s3Bucket"];
  const accessKeyId = cfg["storage.s3AccessKeyId"];
  const secretAccessKey = cfg["storage.s3SecretAccessKey"];
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error("S3 storage needs an endpoint, a bucket, an access key ID and a secret access key (S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY)");
  }
  return s3Storage({
    endpoint,
    bucket,
    accessKeyId,
    secretAccessKey,
    region: cfg["storage.s3Region"],
    forcePathStyle: cfg["storage.s3ForcePathStyle"] !== "false",
    publicUrl: cfg["storage.s3PublicUrl"],
    fetch: opts.fetch,
  });
}

/**
 * STORAGE: `s3` (S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, optional S3_REGION, S3_FORCE_PATH_STYLE
 * and S3_PUBLIC_URL; any of them may come from `NAME_FILE`) or `local` (UPLOAD_DIR). The default is s3 when S3_BUCKET is
 * set, else local.
 */
export function storageFromEnv(opts: { baseUrl: string; secret: string }, env: Env = process.env): FileStorage {
  return storageFromConfig(envStorageConfig(env), { ...opts, uploadDir: env.UPLOAD_DIR });
}

/** The adapter behind a `settingsStorage` (itself for any other storage). */
export const resolveStorage = (storage: FileStorage): Promise<FileStorage> => (storage.resolve ? storage.resolve() : Promise.resolve(storage));

/**
 * Storage that follows the settings center (environment > database > default): every operation checks the storage
 * section's fingerprint (the store caches rows for a few seconds) and rebuilds the adapter when it changed, so a new
 * bucket or driver applies without a restart. Starts from the environment alone, so `name` is right before the first
 * database read. Local-only members (`read`, `verifyPut`, `write`) live on `await storage.resolve()`.
 */
export function settingsStorage(opts: { store: SettingsStore; baseUrl: string; secret: string; env?: Env; fetch?: typeof fetch }): FileStorage {
  const env = opts.env ?? process.env;
  const build = (cfg: StorageConfig) => storageFromConfig(cfg, { baseUrl: opts.baseUrl, secret: opts.secret, uploadDir: env.UPLOAD_DIR, fetch: opts.fetch });
  const initial = envStorageConfig(env);
  let driver = storageDriver(initial) === "s3" ? "s3" : "local";
  let current: { fingerprint: string | null; storage: FileStorage | null; error: Error | null };
  try {
    current = { fingerprint: null, storage: build(initial), error: null };
  } catch (error) {
    // Part of the configuration may live in the database: wait for the first refresh.
    current = { fingerprint: null, storage: null, error: error instanceof Error ? error : new Error(String(error)) };
  }
  let pending: Promise<FileStorage> | null = null;

  const refresh = async (): Promise<FileStorage> => {
    const fingerprint = await opts.store.fingerprint("storage");
    if (fingerprint !== current.fingerprint) {
      const cfg = await opts.store.values("storage");
      driver = storageDriver(cfg) === "s3" ? "s3" : "local";
      try {
        current = { fingerprint, storage: build(cfg), error: null };
      } catch (error) {
        current = { fingerprint, storage: null, error: error instanceof Error ? error : new Error(String(error)) };
      }
    }
    if (!current.storage) throw current.error ?? new Error("File storage is not configured");
    return current.storage;
  };
  const resolve = () => (pending ??= refresh().finally(() => (pending = null)));

  return {
    get name() {
      return driver as "s3" | "local";
    },
    resolve,
    presignPut: async (key, file, expiresIn) => (await resolve()).presignPut(key, file, expiresIn),
    stat: async (key) => (await resolve()).stat(key),
    delete: async (key) => (await resolve()).delete(key),
    downloadUrl: async (key, file) => (await resolve()).downloadUrl(key, file),
    async put(key, data, contentType) {
      const s = await resolve();
      if (!s.put) throw new Error("This storage cannot write server-side");
      await s.put(key, data, contentType);
    },
    async get(key) {
      const s = await resolve();
      if (!s.get) throw new Error("This storage cannot read server-side");
      return s.get(key);
    },
  };
}

// --- Connectivity check --------------------------------------------------------------------------

export type StorageTestStep = { name: "write" | "read" | "delete" | "stat"; ok: boolean; ms: number; error: string | null };
export type StorageTestResult = {
  ok: boolean;
  driver: "s3" | "local";
  steps: StorageTestStep[];
  cors: { checked: boolean; allowed: boolean | null; origin: string | null; detail: string };
};

/**
 * Admins (app or MCP): tests the storage settings as they are now (a configuration saved a moment ago included) by
 * writing a probe object, reading it back, checking its size and deleting it; for S3 it also sends the browser's CORS
 * preflight for a direct PUT from the web origin. Failures are reported in the result, never thrown, and never include
 * credentials.
 */
export async function testStorageSettings(ctx: Ctx, opts: { fetch?: typeof fetch; env?: Env } = {}): Promise<StorageTestResult> {
  await assertSettingsAdmin(ctx);
  const store = settingsStoreOf(ctx);
  store.invalidate();
  const cfg = await store.values("storage");
  return probeStorage(cfg, { origin: ctx.webUrl ?? ctx.files?.baseUrl ?? null, baseUrl: ctx.files?.baseUrl ?? "", uploadDir: (opts.env ?? process.env).UPLOAD_DIR, fetch: opts.fetch });
}

/** The checks of `testStorageSettings` against a storage configuration (no permission check). */
export async function probeStorage(
  cfg: StorageConfig,
  opts: { origin: string | null; baseUrl?: string; uploadDir?: string; fetch?: typeof fetch },
): Promise<StorageTestResult> {
  const origin = opts.origin;
  const driver = storageDriver(cfg) === "s3" ? "s3" : "local";
  const secrets = [cfg["storage.s3SecretAccessKey"], cfg["storage.s3AccessKeyId"]].filter((s): s is string => !!s && s.length >= 4);
  const clean = (error: unknown) => {
    let message = error instanceof Error ? error.message : String(error);
    for (const s of secrets) message = message.split(s).join("••••");
    return message.slice(0, 500);
  };
  const steps: StorageTestStep[] = [];
  const cors: StorageTestResult["cors"] =
    driver === "local" ? { checked: false, allowed: null, origin, detail: "same origin" } : { checked: false, allowed: null, origin, detail: "not checked" };

  let storage: LocalStorage | S3Storage;
  try {
    storage = storageFromConfig(cfg, { baseUrl: opts.baseUrl ?? "", secret: crypto.randomUUID(), uploadDir: opts.uploadDir, fetch: opts.fetch });
  } catch (error) {
    steps.push({ name: "write", ok: false, ms: 0, error: clean(error) });
    return { ok: false, driver, steps, cors };
  }

  const key = `probe/${crypto.randomUUID()}/${crypto.randomUUID()}.txt`;
  const body = new TextEncoder().encode(`terminus storage probe ${new Date().toISOString()}\n`);
  const step = async (name: StorageTestStep["name"], run: () => Promise<void>) => {
    const started = performance.now();
    try {
      await run();
      steps.push({ name, ok: true, ms: Math.round(performance.now() - started), error: null });
      return true;
    } catch (error) {
      steps.push({ name, ok: false, ms: Math.round(performance.now() - started), error: clean(error) });
      return false;
    }
  };

  const written = await step("write", () => storage.put(key, body, "text/plain"));
  if (written) {
    await step("read", async () => {
      const got = await storage.get(key);
      if (!got) throw new Error("The probe object was not found after writing it");
      if (got.length !== body.length || !got.every((b, i) => b === body[i])) throw new Error("The probe object read back differs from what was written");
    });
    await step("stat", async () => {
      const s = await storage.stat(key);
      if (!s) throw new Error("The probe object was not found");
      if (s.size !== body.length) throw new Error(`The stored size is ${s.size}, expected ${body.length}`);
    });
    await step("delete", async () => {
      await storage.delete(key);
      if (await storage.stat(key)) throw new Error("The probe object is still there after deleting it");
    });
  }

  if (storage.name === "s3") {
    if (!origin) cors.detail = "No web origin configured to check";
    else {
      try {
        const res = await (opts.fetch ?? fetch)(storage.objectUrl(key), {
          method: "OPTIONS",
          headers: { Origin: origin, "Access-Control-Request-Method": "PUT", "Access-Control-Request-Headers": "content-type" },
        });
        await res.arrayBuffer().catch(() => undefined);
        const allowOrigin = res.headers.get("access-control-allow-origin");
        const allowMethods = (res.headers.get("access-control-allow-methods") ?? "").toUpperCase();
        const originOk = allowOrigin === "*" || allowOrigin === origin;
        const methodOk = allowMethods.split(/\s*,\s*/).includes("PUT") || allowMethods.trim() === "*";
        cors.checked = true;
        cors.allowed = res.ok && originOk && methodOk;
        cors.detail = cors.allowed
          ? `Browsers on ${origin} may upload directly`
          : !originOk
            ? `The bucket's CORS rules do not allow ${origin} (preflight ${res.status}${allowOrigin ? `, allowed origin ${allowOrigin}` : ""})`
            : `The bucket's CORS rules do not allow PUT (preflight ${res.status}${allowMethods ? `, allowed methods ${allowMethods}` : ""})`;
      } catch (error) {
        cors.checked = true;
        cors.allowed = false;
        cors.detail = `CORS preflight failed: ${clean(error)}`;
      }
    }
  }

  return { ok: steps.length === 4 && steps.every((s) => s.ok), driver, steps, cors };
}
