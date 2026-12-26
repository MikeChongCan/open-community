import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Db } from "@terminus/db";
import { SettingsStore } from "./settings";
import { envStorageConfig, isStorageKey, localStorage, resolveStorage, s3Storage, settingsStorage, storageFromConfig, storageFromEnv, type S3Options } from "./storage";

const KEY = "private/0190a6b2-0000-7000-8000-000000000001/0190a6b2-0000-7000-8000-000000000002.png";
const creds = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" };

function recorder(respond: (req: Request) => Response = () => new Response(null, { status: 200 })) {
  const calls: Request[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    calls.push(req);
    return respond(req);
  }) as typeof fetch;
  return { calls, fetch: fetchFn };
}

const s3 = (o: Partial<S3Options> = {}) => s3Storage({ endpoint: "http://rustfs:9000", bucket: "uploads", ...creds, ...o });

describe("s3Storage addressing", () => {
  test("path-style by default: presigned PUT and GET", async () => {
    const put = await s3().presignPut(KEY, { contentType: "image/png", size: 10 }, 900);
    const u = new URL(put.url);
    expect(u.origin).toBe("http://rustfs:9000");
    expect(u.pathname).toBe(`/uploads/${KEY}`);
    expect(u.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(u.searchParams.get("X-Amz-Credential")).toContain("/us-east-1/s3/aws4_request");
    expect(u.searchParams.get("X-Amz-SignedHeaders")).toContain("content-type");
    expect(put.headers).toEqual({ "content-type": "image/png" });

    const get = new URL((await s3().downloadUrl(KEY, { contentType: "image/png", filename: "a.png", public: false, inline: true }))!);
    expect(get.origin).toBe("http://rustfs:9000");
    expect(get.pathname).toBe(`/uploads/${KEY}`);
    expect(get.searchParams.get("response-content-type")).toBe("image/png");
    expect(get.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
  });

  test("virtual-hosted when forcePathStyle is false", async () => {
    const store = s3({ endpoint: "https://s3.eu-central-1.amazonaws.com", forcePathStyle: false, region: "eu-central-1" });
    const put = new URL((await store.presignPut(KEY, { contentType: "image/png", size: 10 }, 900)).url);
    expect(put.host).toBe("uploads.s3.eu-central-1.amazonaws.com");
    expect(put.pathname).toBe(`/${KEY}`);
    expect(put.searchParams.get("X-Amz-Credential")).toContain("/eu-central-1/s3/aws4_request");
    const get = new URL((await store.downloadUrl(KEY, { contentType: "image/png", filename: "a.png", public: false, inline: false }))!);
    expect(get.host).toBe("uploads.s3.eu-central-1.amazonaws.com");
    expect(get.pathname).toBe(`/${KEY}`);
    expect(store.objectUrl(KEY)).toBe(`https://uploads.s3.eu-central-1.amazonaws.com/${KEY}`);
  });

  test("keeps an endpoint path prefix and the port", () => {
    expect(s3({ endpoint: "http://gw:8333/s3/" }).objectUrl(KEY)).toBe(`http://gw:8333/s3/uploads/${KEY}`);
    expect(s3({ endpoint: "http://gw:8333", forcePathStyle: false }).objectUrl(KEY)).toBe(`http://uploads.gw:8333/${KEY}`);
  });

  test("region auto stays for R2", async () => {
    const put = new URL((await s3({ region: "auto" }).presignPut(KEY, { contentType: "image/png", size: 1 }, 60)).url);
    expect(put.searchParams.get("X-Amz-Credential")).toContain("/auto/s3/aws4_request");
  });

  test("HEAD, DELETE, PUT, GET requests in both modes", async () => {
    for (const forcePathStyle of [true, false]) {
      const r = recorder((req) =>
        req.method === "HEAD"
          ? new Response(null, { status: 200, headers: { "content-length": "42", "content-type": "image/png" } })
          : req.method === "GET"
            ? new Response(new Uint8Array([1, 2, 3]))
            : new Response(null, { status: 204 }),
      );
      const store = s3({ forcePathStyle, fetch: r.fetch });
      const expected = forcePathStyle ? `http://rustfs:9000/uploads/${KEY}` : `http://uploads.rustfs:9000/${KEY}`;
      expect(await store.stat(KEY)).toEqual({ size: 42, contentType: "image/png" });
      await store.delete(KEY);
      await store.put(KEY, new Uint8Array([9]), "image/png");
      expect(await store.get(KEY)).toEqual(new Uint8Array([1, 2, 3]));
      expect(r.calls.map((c) => [c.method, c.url])).toEqual([
        ["HEAD", expected],
        ["DELETE", expected],
        ["PUT", expected],
        ["GET", expected],
      ]);
      for (const c of r.calls) expect(c.headers.get("authorization")).toContain("Credential=AKIDEXAMPLE/");
      expect(r.calls[2]!.headers.get("content-type")).toBe("image/png");
    }
  });

  test("404 is null; other failures carry the S3 error code", async () => {
    const missing = s3({ fetch: recorder(() => new Response(null, { status: 404 })).fetch });
    expect(await missing.stat(KEY)).toBeNull();
    expect(await missing.get(KEY)).toBeNull();
    await missing.delete(KEY);
    const denied = s3({ fetch: recorder(() => new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 })).fetch });
    await expect(denied.put(KEY, new Uint8Array(1), "image/png")).rejects.toThrow("403 AccessDenied");
  });

  test("probe keys are valid storage keys; others are refused", () => {
    expect(isStorageKey(`probe/${crypto.randomUUID()}/${crypto.randomUUID()}.txt`)).toBe(true);
    expect(isStorageKey("../etc/passwd")).toBe(false);
    expect(() => s3().objectUrl("a/b")).toThrow("Invalid storage key");
  });
});

describe("configuration", () => {
  test("env: S3_FORCE_PATH_STYLE and defaults", () => {
    const env = { S3_ENDPOINT: "https://s3.amazonaws.com", S3_BUCKET: "b", S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "s", S3_FORCE_PATH_STYLE: "false" };
    const cfg = envStorageConfig(env);
    expect(cfg["storage.s3Region"]).toBe("us-east-1");
    const store = storageFromConfig(cfg, { baseUrl: "http://api", secret: "x" });
    expect(store.name).toBe("s3");
    if (store.name === "s3") expect(store.objectUrl(KEY)).toBe(`https://b.s3.amazonaws.com/${KEY}`);
    expect(storageFromEnv({ baseUrl: "http://api", secret: "x" }, {}).name).toBe("local");
    expect(() => storageFromEnv({ baseUrl: "http://api", secret: "x" }, { STORAGE: "s3" })).toThrow("S3 storage needs");
  });
});

/** A SettingsStore over fake rows (the store only reads `db.select().from(table)`). */
function fakeStore(env: Record<string, string | undefined>) {
  const rows = new Map<string, string>();
  const db = { select: () => ({ from: async () => [...rows].map(([key, value]) => ({ key, value, encrypted: false, updatedAt: new Date(), updatedBy: null })) }) } as unknown as Db;
  return { rows, store: new SettingsStore(db, { env, ttlMs: 0 }) };
}

describe("settingsStorage", () => {
  test("starts from the environment and swaps when the settings change", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "terminus-storage-"));
    try {
      const env = { UPLOAD_DIR: dir };
      const { rows, store } = fakeStore(env);
      const r = recorder((req) => (req.method === "HEAD" ? new Response(null, { status: 404 }) : new Response(null)));
      const storage = settingsStorage({ store, baseUrl: "http://api", secret: "x", env, fetch: r.fetch });
      expect(storage.name).toBe("local");
      expect((await resolveStorage(storage)).name).toBe("local");
      expect(await storage.stat(KEY)).toBeNull();

      for (const [k, v] of Object.entries({ "storage.s3Endpoint": "http://rustfs:9000", "storage.s3Bucket": "uploads", "storage.s3AccessKeyId": "a", "storage.s3SecretAccessKey": "s" })) rows.set(k, v);
      expect(await storage.stat(KEY)).toBeNull();
      expect(storage.name).toBe("s3");
      expect(r.calls.map((c) => c.url)).toEqual([`http://rustfs:9000/uploads/${KEY}`]);
      const first = await resolveStorage(storage);
      expect(await resolveStorage(storage)).toBe(first); // unchanged settings keep the adapter

      rows.set("storage.s3ForcePathStyle", "false");
      await storage.stat(KEY);
      expect(r.calls.at(-1)!.url).toBe(`http://uploads.rustfs:9000/${KEY}`);

      rows.set("storage.driver", "local");
      expect((await resolveStorage(storage)).name).toBe("local");
      expect(storage.name).toBe("local");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the environment wins over the database", async () => {
    const env = { S3_ENDPOINT: "http://env:9000", S3_BUCKET: "envb", S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "s" };
    const { rows, store } = fakeStore(env);
    rows.set("storage.s3Bucket", "dbb");
    rows.set("storage.driver", "local");
    const r = recorder(() => new Response(null, { status: 404 }));
    const storage = settingsStorage({ store, baseUrl: "http://api", secret: "x", env, fetch: r.fetch });
    expect(storage.name).toBe("s3");
    await storage.stat(KEY);
    // storage.driver comes from the database (STORAGE is unset), the bucket from the environment.
    expect(storage.name).toBe("local");
    rows.delete("storage.driver");
    await storage.stat(KEY);
    expect(r.calls.at(-1)!.url).toBe(`http://env:9000/envb/${KEY}`);
  });

  test("an incomplete env config waits for the database", async () => {
    const env = { S3_BUCKET: "b" };
    const { rows, store } = fakeStore(env);
    const storage = settingsStorage({ store, baseUrl: "http://api", secret: "x", env, fetch: recorder(() => new Response(null, { status: 404 })).fetch });
    expect(storage.name).toBe("s3");
    await expect(storage.stat(KEY)).rejects.toThrow("S3 storage needs");
    rows.set("storage.s3Endpoint", "http://rustfs:9000");
    rows.set("storage.s3AccessKeyId", "a");
    rows.set("storage.s3SecretAccessKey", "s");
    expect(await storage.stat(KEY)).toBeNull();
  });
});

describe("localStorage put/get", () => {
  test("round trip", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "terminus-storage-"));
    try {
      const store = localStorage({ dir, baseUrl: "http://api", secret: "x" });
      expect(await store.get(KEY)).toBeNull();
      await store.put(KEY, new TextEncoder().encode("hi"), "text/plain");
      expect(new TextDecoder().decode((await store.get(KEY))!)).toBe("hi");
      expect(await store.stat(KEY)).toEqual({ size: 2 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
