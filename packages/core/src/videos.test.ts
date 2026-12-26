import { expect, test } from "bun:test";
import { createHmac, generateKeyPairSync, verify } from "node:crypto";
import { s3Storage } from "./storage";
import { readVideoStreamToken, signStreamToken, storageVideoHost, streamState, streamVideoHost, verifyStreamWebhook, videoHostingFromEnv, videoStreamToken, type VideoRow } from "./videos";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

const video = (over: Partial<VideoRow> = {}): VideoRow => ({
  id: "0190f0aa-0000-7000-8000-000000000001",
  communityId: "0190f0aa-0000-7000-8000-0000000000aa",
  spaceId: "0190f0aa-0000-7000-8000-0000000000bb",
  ownerId: null,
  provider: "storage",
  providerRef: "private/0190f0aa-0000-7000-8000-0000000000aa/0190f0aa-0000-7000-8000-000000000001.mp4",
  status: "ready",
  filename: "intro.mp4",
  contentType: "video/mp4",
  size: 1000,
  durationSeconds: 60,
  thumbnailUrl: null,
  error: null,
  sourceUrl: null,
  readyAt: new Date(),
  createdAt: new Date(),
  updatedAt: new Date(),
  ...over,
});

test("Stream tokens are RS256 JWTs for the video, with the key id and an expiry; a base64 PEM (as Cloudflare gives it) works too", () => {
  const now = 1_800_000_000_000;
  for (const key of [pem, Buffer.from(pem).toString("base64")]) {
    const token = signStreamToken({ keyId: "kid-1", privateKey: key, uid: "abc123", expiresIn: 3600, now });
    const [h, p, s] = token.split(".");
    expect(JSON.parse(Buffer.from(h!, "base64url").toString())).toEqual({ alg: "RS256", kid: "kid-1", typ: "JWT" });
    const payload = JSON.parse(Buffer.from(p!, "base64url").toString());
    expect(payload).toEqual({ sub: "abc123", kid: "kid-1", exp: now / 1000 + 3600, nbf: now / 1000 - 60 });
    expect(verify("RSA-SHA256", Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s!, "base64url"))).toBe(true);
  }
});

test("Stream webhooks: the HMAC of time.body with the secret, at most five minutes old", () => {
  const body = JSON.stringify({ uid: "abc", readyToStream: true });
  const now = Date.now();
  const time = Math.floor(now / 1000);
  const sig = createHmac("sha256", "whsec").update(`${time}.${body}`).digest("hex");
  expect(verifyStreamWebhook("whsec", `time=${time},sig1=${sig}`, body, now)).toBe(true);
  expect(verifyStreamWebhook("other", `time=${time},sig1=${sig}`, body, now)).toBe(false);
  expect(verifyStreamWebhook("whsec", `time=${time},sig1=${sig}`, body + " ", now)).toBe(false);
  expect(verifyStreamWebhook("whsec", `time=${time},sig1=${sig}`, body, now + 400_000)).toBe(false);
  expect(verifyStreamWebhook("whsec", null, body, now)).toBe(false);
});

test("Stream states map onto ours, with duration and errors", () => {
  expect(streamState({ status: { state: "pendingupload" } }).status).toBe("uploading");
  expect(streamState({ status: { state: "queued" }, duration: -1 })).toMatchObject({ status: "processing", durationSeconds: null });
  expect(streamState({ readyToStream: true, status: { state: "ready" }, duration: 61.4, size: 99 })).toMatchObject({ status: "ready", durationSeconds: 61, size: 99, hasThumbnail: true });
  expect(streamState({ status: { state: "error", errorReasonText: "bad codec" } })).toMatchObject({ status: "error", error: "bad codec" });
});

test("Stream host: tus direct uploads that require signed URLs, status checks, copy from a URL, signed HLS and thumbnails", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.includes("direct_user=true")) return new Response(null, { status: 201, headers: { location: "https://upload.cloudflarestream.com/tus/xyz", "stream-media-id": "uid-1" } });
    if (url.endsWith("/copy")) return Response.json({ success: true, result: { uid: "uid-2", status: { state: "downloading" } } });
    if (url.endsWith("/uid-1")) return Response.json({ success: true, result: { uid: "uid-1", readyToStream: true, status: { state: "ready" }, duration: 125 } });
    return Response.json({ success: false, errors: [{ message: "nope" }] }, { status: 404 });
  }) as unknown as typeof fetch;
  const host = streamVideoHost({ accountId: "acc", apiToken: "tok", customerCode: "c0de", signingKeyId: "kid", signingKey: pem, fetch: fakeFetch, now: () => 1_800_000_000_000 });
  const created = await host.createUpload({ videoId: "v1", communityId: "c1", filename: "a.mp4", contentType: "video/mp4", size: 123 });
  expect(created).toEqual({ ref: "uid-1", upload: { protocol: "tus", url: "https://upload.cloudflarestream.com/tus/xyz", headers: { "tus-resumable": "1.0.0" }, chunkSize: 50 * 1024 * 1024 } });
  const headers = calls[0]!.init!.headers as Record<string, string>;
  expect(calls[0]!.url).toBe("https://api.cloudflare.com/client/v4/accounts/acc/stream?direct_user=true");
  expect(headers["upload-length"]).toBe("123");
  expect(headers["upload-metadata"]).toContain("requiresignedurls");
  expect(headers.authorization).toBe("Bearer tok");
  expect(await host.check(video({ provider: "stream", providerRef: "uid-1" }))).toMatchObject({ status: "ready", durationSeconds: 125 });
  const copied = await host.ingest({ videoId: "v2", communityId: "c1", url: "https://assets.example.test/x", filename: "x.mp4" });
  expect(copied).toMatchObject({ ref: "uid-2", state: { status: "processing" } });
  expect(JSON.parse(String(calls.at(-1)!.init!.body))).toMatchObject({ url: "https://assets.example.test/x", requireSignedURLs: true });
  const play = await host.playback(video({ provider: "stream", providerRef: "uid-1" }), 3600);
  expect(play.kind).toBe("hls");
  expect(play.url).toMatch(/^https:\/\/customer-c0de\.cloudflarestream\.com\/[\w-]+\.[\w-]+\.[\w-]+\/manifest\/video\.m3u8$/);
  const jwt = play.url.split("/")[3]!;
  expect(JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString())).toMatchObject({ sub: "uid-1", exp: 1_800_000_000 + 3600 });
  expect(await host.thumbnail!(video({ provider: "stream", providerRef: "uid-1" }), 60)).toMatch(/\/thumbnails\/thumbnail\.jpg$/);
});

test("storage host on S3: a presigned PUT to upload, and a signed GET for the playback TTL (not the 5-minute download TTL)", async () => {
  const storage = s3Storage({ endpoint: "https://s3.example.test", bucket: "b", accessKeyId: "AK", secretAccessKey: "SK", region: "us-east-1" });
  const host = storageVideoHost({ storage, secret: "s" });
  const up = await host.createUpload({ videoId: "0190f0aa-0000-7000-8000-000000000001", communityId: "0190f0aa-0000-7000-8000-0000000000aa", filename: "a.mov", contentType: "video/quicktime", size: 10 });
  expect(up.ref).toBe("private/0190f0aa-0000-7000-8000-0000000000aa/0190f0aa-0000-7000-8000-000000000001.mov");
  expect(up.upload.protocol).toBe("put");
  expect(up.upload.url).toContain("X-Amz-Signature=");
  const play = await host.playback(video(), 3600);
  expect(play.kind).toBe("file");
  const url = new URL(play.url);
  expect(url.origin).toBe("https://s3.example.test");
  expect(url.searchParams.get("X-Amz-Expires")).toBe("3600");
  expect(url.searchParams.get("X-Amz-Signature")).toBeTruthy();
  expect(url.searchParams.get("response-content-disposition")).toStartWith("inline");
  expect(host.maxBytes).toBe(5 * 1024 ** 3);
});

test("local stream links: signed, bound to the file and the expiry", () => {
  const now = Date.now();
  const token = videoStreamToken("secret", { key: "private/a/b.mp4", contentType: "video/mp4" }, Math.floor(now / 1000) + 60);
  expect(readVideoStreamToken("secret", token, now)).toEqual({ key: "private/a/b.mp4", contentType: "video/mp4" });
  expect(readVideoStreamToken("secret", token, now + 61_000)).toBeNull();
  expect(readVideoStreamToken("other", token, now)).toBeNull();
  expect(readVideoStreamToken("secret", `${token}x`, now)).toBeNull();
});

test("VIDEO_PROVIDER picks the host; storage is the default and Stream needs its settings", () => {
  const storage = s3Storage({ endpoint: "https://s3.example.test", bucket: "b", accessKeyId: "AK", secretAccessKey: "SK" });
  expect(videoHostingFromEnv({ storage, secret: "s" }, {}).primary.provider).toBe("storage");
  expect(() => videoHostingFromEnv({ storage, secret: "s" }, { VIDEO_PROVIDER: "stream" })).toThrow(/CF_STREAM_ACCOUNT_ID/);
  expect(() => videoHostingFromEnv({ storage, secret: "s" }, { VIDEO_PROVIDER: "youtube" })).toThrow(/Unknown VIDEO_PROVIDER/);
  const env = { VIDEO_PROVIDER: "stream", CF_STREAM_ACCOUNT_ID: "a", CF_STREAM_API_TOKEN: "t", CF_STREAM_CUSTOMER_CODE: "c", CF_STREAM_SIGNING_KEY_ID: "k", CF_STREAM_SIGNING_KEY: pem };
  const hosting = videoHostingFromEnv({ storage, secret: "s" }, env);
  expect(hosting.primary.provider).toBe("stream");
  expect(Object.keys(hosting.hosts).sort()).toEqual(["storage", "stream"]);
});
