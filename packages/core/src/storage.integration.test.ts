/**
 * Against real S3-compatible servers; skipped unless their endpoints are set. Each needs an existing bucket (CORS rules
 * allowing S3_INTEGRATION_ORIGIN for PUT are checked when that is set):
 *
 *   S3_INTEGRATION_RUSTFS_ENDPOINT=http://localhost:9000 S3_INTEGRATION_SEAWEEDFS_ENDPOINT=http://localhost:8333 \
 *   S3_INTEGRATION_BUCKET=terminus S3_INTEGRATION_ACCESS_KEY_ID=… S3_INTEGRATION_SECRET_ACCESS_KEY=… \
 *   S3_INTEGRATION_ORIGIN=http://web.test bun test storage.integration
 *
 * Per-server overrides: S3_INTEGRATION_<RUSTFS|SEAWEEDFS>_<BUCKET|ACCESS_KEY_ID|SECRET_ACCESS_KEY>.
 */
import { describe, expect, test } from "bun:test";
import { probeStorage, s3Storage, type StorageConfig } from "./storage";

const env = process.env;

for (const server of ["RUSTFS", "SEAWEEDFS"] as const) {
  const endpoint = env[`S3_INTEGRATION_${server}_ENDPOINT`];
  const pick = (name: string) => env[`S3_INTEGRATION_${server}_${name}`] || env[`S3_INTEGRATION_${name}`] || "";
  const bucket = pick("BUCKET");
  const accessKeyId = pick("ACCESS_KEY_ID");
  const secretAccessKey = pick("SECRET_ACCESS_KEY");
  const origin = env.S3_INTEGRATION_ORIGIN || null;

  describe.skipIf(!endpoint)(`S3 storage on ${server.toLowerCase()}`, () => {
    const storage = () => s3Storage({ endpoint: endpoint!, bucket, accessKeyId, secretAccessKey, forcePathStyle: true });
    const newKey = (ext = ".bin") => `private/${crypto.randomUUID()}/${crypto.randomUUID()}${ext}`;

    test("presigned PUT → stat → presigned GET → delete → stat null", async () => {
      const s3 = storage();
      const key = newKey(".png");
      const bytes = crypto.getRandomValues(new Uint8Array(2048));
      const put = await s3.presignPut(key, { contentType: "image/png", size: bytes.length }, 300);
      const res = await fetch(put.url, { method: "PUT", headers: put.headers, body: bytes });
      expect(res.status).toBe(200);

      const st = await s3.stat(key);
      expect(st?.size).toBe(bytes.length);
      expect(st?.contentType).toBe("image/png");

      const url = await s3.downloadUrl(key, { contentType: "image/png", filename: "photo.png", public: false, inline: true });
      const got = await fetch(url!);
      expect(got.status).toBe(200);
      expect(got.headers.get("content-type")).toBe("image/png");
      expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes);

      await s3.delete(key);
      expect(await s3.stat(key)).toBeNull();
    });

    test("a presigned PUT with a different size is refused", async () => {
      const s3 = storage();
      const key = newKey();
      const put = await s3.presignPut(key, { contentType: "application/octet-stream", size: 10 }, 300);
      const res = await fetch(put.url, { method: "PUT", headers: put.headers, body: new Uint8Array(11) });
      expect(res.ok).toBe(false);
      await s3.delete(key);
    });

    test("server-side put / get", async () => {
      const s3 = storage();
      const key = newKey(".txt");
      const bytes = new TextEncoder().encode("hello from terminus");
      await s3.put(key, bytes, "text/plain");
      expect(await s3.get(key)).toEqual(bytes);
      expect((await s3.stat(key))?.size).toBe(bytes.length);
      await s3.delete(key);
      expect(await s3.get(key)).toBeNull();
    });

    test("connectivity probe", async () => {
      const cfg: StorageConfig = {
        "storage.driver": "s3",
        "storage.s3Endpoint": endpoint,
        "storage.s3Bucket": bucket,
        "storage.s3AccessKeyId": accessKeyId,
        "storage.s3SecretAccessKey": secretAccessKey,
        "storage.s3Region": "us-east-1",
        "storage.s3ForcePathStyle": "true",
      };
      const result = await probeStorage(cfg, { origin });
      expect(result.steps.map((s) => [s.name, s.ok, s.error])).toEqual([
        ["write", true, null],
        ["read", true, null],
        ["stat", true, null],
        ["delete", true, null],
      ]);
      expect(result.ok).toBe(true);
      if (origin) expect(result.cors).toMatchObject({ checked: true, allowed: true, origin });

      const wrong = await probeStorage({ ...cfg, "storage.s3SecretAccessKey": "not-the-secret-key" }, { origin: null });
      expect(wrong.ok).toBe(false);
      expect(wrong.steps[0]).toMatchObject({ name: "write", ok: false });
      expect(JSON.stringify(wrong)).not.toContain("not-the-secret-key");
      expect(JSON.stringify(wrong)).not.toContain(accessKeyId);

      const otherOrigin = await probeStorage(cfg, { origin: "https://not-allowed.example" });
      expect(otherOrigin.cors).toMatchObject({ checked: true, allowed: false });
    });
  });
}
