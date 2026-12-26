import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { like } from "drizzle-orm";
import { SettingsStore, settingsStorage } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/**
 * Issues #41/#43: storage configured in the settings center (no environment variables), tested, and switched without a
 * restart. With S3_INTEGRATION_RUSTFS_ENDPOINT (+ S3_INTEGRATION_ACCESS_KEY_ID / _SECRET_ACCESS_KEY, optional
 * S3_INTEGRATION_BUCKET; the bucket must exist) an image is uploaded through the API into a real RustFS and read back.
 */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const base = "http://test";
const settings = new SettingsStore(db, { env: { NODE_ENV: "test" }, ttlMs: 0 });
let app: ReturnType<typeof createApp>;
let s: Awaited<ReturnType<typeof seed>>;
let dir: string;
const previousUploadDir = process.env.UPLOAD_DIR;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...crypto.getRandomValues(new Uint8Array(64))]);

async function call(key: string, method: string, p: string, body?: unknown) {
  const res = await app.fetch(new Request(`${base}/api/v1${p}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, json: (await res.json()) as any };
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "terminus-storage-settings-"));
  process.env.UPLOAD_DIR = dir;
  const slug = `storage-settings-${Date.now()}`;
  s = await seed(db, slug);
  const storage = settingsStorage({ store: settings, baseUrl: base, secret: "test-secret", env: { UPLOAD_DIR: dir } });
  app = createApp(db, [], { files: { storage, baseUrl: base }, communitySlug: slug, settings, webUrl: "http://web.test" });
});

afterAll(async () => {
  await db.delete(schema.instanceSettings).where(like(schema.instanceSettings.key, "storage.%"));
  await rm(dir, { recursive: true, force: true });
  if (previousUploadDir === undefined) delete process.env.UPLOAD_DIR;
  else process.env.UPLOAD_DIR = previousUploadDir;
});

test("storage settings: admins read them with sources; members cannot; local storage passes its test", async () => {
  await db.delete(schema.instanceSettings).where(like(schema.instanceSettings.key, "storage.%"));
  const got = await call(s.keys.admin, "GET", "/settings/storage");
  expect(got.status).toBe(200);
  const byKey = Object.fromEntries(got.json.items.map((i: any) => [i.key, i]));
  expect(byKey["storage.s3Region"]).toMatchObject({ value: "us-east-1", source: "default", readOnly: false });
  expect(byKey["storage.s3ForcePathStyle"]).toMatchObject({ value: "true", source: "default" });
  expect((await call(s.keys.member, "GET", "/settings/storage")).status).toBe(403);
  const tested = await call(s.keys.admin, "POST", "/settings/storage/test");
  expect(tested.json).toMatchObject({ ok: true, driver: "local" });
  expect(tested.json.steps.every((x: any) => x.ok)).toBe(true);
});

const endpoint = process.env.S3_INTEGRATION_RUSTFS_ENDPOINT;
describe.skipIf(!endpoint)("RustFS through the settings center", () => {
  const bucket = process.env.S3_INTEGRATION_BUCKET || "wt43-uploads";
  const accessKeyId = process.env.S3_INTEGRATION_ACCESS_KEY_ID!;
  const secretAccessKey = process.env.S3_INTEGRATION_SECRET_ACCESS_KEY!;

  test("switch to RustFS online, test it, upload an image through the API and read it back", async () => {
    const set = await call(s.keys.admin, "PUT", "/settings/storage", { driver: "s3", s3Endpoint: endpoint, s3Bucket: bucket, s3AccessKeyId: accessKeyId, s3SecretAccessKey: secretAccessKey, s3ForcePathStyle: "true" });
    expect(set.status).toBe(200);
    expect(JSON.stringify(set.json)).not.toContain(secretAccessKey);
    expect(set.json.items.find((i: any) => i.key === "storage.driver")).toMatchObject({ value: "s3", source: "db" });

    const tested = await call(s.keys.admin, "POST", "/settings/storage/test");
    expect(tested.json.driver).toBe("s3");
    expect(tested.json.ok).toBe(true);
    expect(tested.json.steps.map((x: any) => x.name)).toEqual(expect.arrayContaining(["write", "read", "delete"]));

    // No restart: the next upload goes to RustFS.
    const started = await call(s.keys.admin, "POST", "/uploads", { purpose: "post_image", spaceId: s.spaces.general.id, contentType: "image/png", size: PNG.byteLength, filename: "photo.png" });
    expect(started.status).toBe(200);
    expect(started.json.uploadUrl.startsWith(`${endpoint}/${bucket}/`)).toBe(true);
    const put = await fetch(started.json.uploadUrl, { method: "PUT", headers: started.json.headers, body: PNG });
    expect(put.status).toBe(200);
    const done = await call(s.keys.admin, "POST", `/uploads/${started.json.upload.id}/complete`);
    expect(done.status).toBe(200);

    // Reading checks access, then redirects to a short-lived presigned GET.
    const file = await app.fetch(new Request(new URL(done.json.url, base).href, { headers: { authorization: `Bearer ${s.keys.admin}` } }));
    expect(file.status).toBe(302);
    const signed = file.headers.get("location")!;
    expect(signed).toContain("X-Amz-Signature=");
    const bytes = new Uint8Array(await (await fetch(signed)).arrayBuffer());
    expect(bytes).toEqual(PNG);

    // Back to local disk, again without a restart.
    await call(s.keys.admin, "PUT", "/settings/storage", { driver: null, s3Endpoint: null, s3Bucket: null, s3AccessKeyId: null, s3SecretAccessKey: null, s3ForcePathStyle: null });
    const again = await call(s.keys.admin, "POST", "/uploads", { purpose: "avatar", contentType: "image/png", size: PNG.byteLength, filename: "a.png" });
    expect(again.json.uploadUrl.startsWith(`${base}/files/upload/`)).toBe(true);
  });
});
