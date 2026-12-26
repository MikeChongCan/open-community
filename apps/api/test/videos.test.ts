import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { grantCoursePurchase, issueApiKey, localStorage, storageVideoHost, streamVideoHost, videoStreamToken, type VideoHosting } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/**
 * Lesson video hosting and paid-media protection (#38): uploads by those who edit the course (storage: a signed PUT;
 * Stream: a tus upload), playback addresses issued only after the access check (buyers, grantees and free previews;
 * never non-buyers or visitors), signed local stream links that expire, Stream webhooks that fill in duration and
 * thumbnail, and course attachments under the same rules.
 */

setDefaultTimeout(60_000);
const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const base = "http://test";
const SECRET = "video-test-secret";
let dir: string;
let app: ReturnType<typeof createApp>;
let s: Awaited<ReturnType<typeof seed>>;
let n = 0;
const MP4 = new Uint8Array(Array.from({ length: 1000 }, (_, i) => i % 256));

async function call(target: ReturnType<typeof createApp>, key: string | null, method: string, p: string, body?: unknown) {
  const res = await target.fetch(
    new Request(`${base}/api/v1${p}`, {
      method,
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
}
const api = (key: string | null, method: string, p: string, body?: unknown) => call(app, key, method, p, body);
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

async function member(name: string) {
  const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `${name}${n++}`, displayName: name }).returning();
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "t", scopes: { actions: ["*"] } }) };
}

async function course(target: ReturnType<typeof createApp>, access: string) {
  const created = await call(target, s.keys.admin, "POST", "/courses", { name: `Video course ${n++}`, visibility: "open", access });
  expect(created.status).toBe(200);
  const section = await call(target, s.keys.admin, "POST", `/courses/${created.json.id}/sections`, { title: "One" });
  return { courseId: created.json.id as string, sectionId: section.json.id as string };
}

async function lesson(target: ReturnType<typeof createApp>, sectionId: string, blocks: unknown[], extra: Record<string, unknown> = {}) {
  const created = await call(target, s.keys.admin, "POST", `/course-sections/${sectionId}/lessons`, { title: `Lesson ${n++}`, blocks, ...extra });
  expect(created.status).toBe(200);
  return created.json;
}

/** Uploads MP4 bytes as a lesson video on local storage and completes it. */
async function uploadVideo(courseId: string, durationSeconds = 42) {
  const started = await api(s.keys.admin, "POST", "/videos", { courseId, filename: "intro.mp4", contentType: "video/mp4", size: MP4.byteLength });
  expect(started.status).toBe(200);
  expect(started.json.upload.protocol).toBe("put");
  expect(started.json.video.status).toBe("uploading");
  // Not there yet: completing is refused.
  expect((await api(s.keys.admin, "POST", `/videos/${started.json.video.id}/complete`, {})).json.data.reason).toBe("VIDEO_NOT_UPLOADED_YET");
  const put = await app.fetch(new Request(started.json.upload.url, { method: "PUT", headers: started.json.upload.headers, body: MP4 }));
  expect(put.status).toBe(200);
  const done = await api(s.keys.admin, "POST", `/videos/${started.json.video.id}/complete`, { durationSeconds });
  expect(done.status).toBe(200);
  return done.json;
}

beforeAll(async () => {
  s = await seed(db, `videos-${Date.now()}`);
  dir = await mkdtemp(path.join(tmpdir(), "terminus-videos-"));
  app = createApp(db, [], { secret: SECRET, files: { storage: localStorage({ dir, baseUrl: base, secret: "upload-secret" }), baseUrl: base } });
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  await db.$client.end();
});

test("storage videos: editors upload, the lesson block points at the video, duration fills in; students and visitors cannot upload", async () => {
  const c = await course(app, "open");
  const student = await member("student");
  expect((await api(student.key, "POST", "/videos", { courseId: c.courseId, filename: "a.mp4", contentType: "video/mp4", size: 10 })).status).toBe(403);
  expect((await api(null, "POST", "/videos", { courseId: c.courseId, filename: "a.mp4", contentType: "video/mp4", size: 10 })).status).toBe(401);
  expect((await api(s.keys.admin, "POST", "/videos", { courseId: c.courseId, filename: "a.pdf", contentType: "application/pdf", size: 10 })).json.data.reason).toBe("VIDEO_TYPE_NOT_ALLOWED");
  expect((await api(s.keys.admin, "POST", "/videos", { courseId: c.courseId, filename: "a.mp4", contentType: "video/mp4", size: 100 * 1024 * 1024 })).json.data.reason).toBe("VIDEO_TOO_LARGE");

  const video = await uploadVideo(c.courseId, 42);
  expect(video).toMatchObject({ status: "ready", provider: "storage", durationSeconds: 42, size: MP4.byteLength });
  expect((await api(s.keys.admin, "GET", `/videos/${video.id}`)).json.status).toBe("ready");
  expect((await api(student.key, "GET", `/videos/${video.id}`)).status).toBe(403);

  const l = await lesson(app, c.sectionId, [{ type: "video", videoId: video.id, title: "Intro" }]);
  expect(l.blocks[0]).toMatchObject({ type: "video", videoId: video.id, url: "", durationSeconds: 42 });
  expect(l.videos).toEqual([{ id: video.id, status: "ready", durationSeconds: 42, thumbnailUrl: null }]);
  // A video block needs a source; another course's video is refused.
  expect((await api(s.keys.admin, "POST", `/course-sections/${c.sectionId}/lessons`, { title: "x", blocks: [{ type: "video" }] })).json.data.reason).toBe("VIDEO_BLOCK_NEEDS_SOURCE");
  const other = await course(app, "open");
  const foreign = await uploadVideo(other.courseId);
  expect((await api(s.keys.admin, "PATCH", `/course-lessons/${l.id}`, { blocks: [{ type: "video", videoId: foreign.id }] })).json.data.reason).toBe("VIDEO_NOT_IN_COURSE");
  // The video key is never served as a plain file.
  const [row] = await db.select().from(schema.videos).where(eq(schema.videos.id, video.id));
  expect((await app.fetch(new Request(`${base}/files/${row!.providerRef}`, { headers: { authorization: `Bearer ${s.keys.admin}` } }))).status).toBe(404);
});

test("paid course: buyers play (signed stream link with byte ranges); non-buyers get 403, visitors 401, expired or forged links 403; previews play for everyone", async () => {
  const c = await course(app, "paid");
  const video = await uploadVideo(c.courseId, 30);
  const paid = await lesson(app, c.sectionId, [{ type: "text", doc: doc("paid") }, { type: "video", videoId: video.id }]);
  const preview = await lesson(app, c.sectionId, [{ type: "video", videoId: video.id }], { isPreview: true });
  await api(s.keys.admin, "POST", `/courses/${c.courseId}/publish`, { lessonIds: [paid.id, preview.id] });
  const buyer = await member("buyer");

  // Not bought: refused, through the paid lesson and without one; visitors are not signed in.
  for (const q of [`?lessonId=${paid.id}`, ""]) {
    const denied = await api(buyer.key, "GET", `/videos/${video.id}/playback${q}`);
    expect(denied.status).toBe(403);
    expect(denied.json.data.reason).toBe("COURSE_LOCK_PAID");
  }
  expect((await api(null, "GET", `/videos/${video.id}/playback?lessonId=${paid.id}`)).status).toBe(401);
  // The free preview plays for the non-buyer, through that lesson only.
  const previewPlay = await api(buyer.key, "GET", `/videos/${video.id}/playback?lessonId=${preview.id}`);
  expect(previewPlay.status).toBe(200);
  // A lesson that does not show the video does not open it.
  const unrelated = await lesson(app, c.sectionId, [{ type: "text", doc: doc("free") }], { isPreview: true });
  await api(s.keys.admin, "POST", `/courses/${c.courseId}/publish`, { lessonIds: [unrelated.id] });
  expect((await api(buyer.key, "GET", `/videos/${video.id}/playback?lessonId=${unrelated.id}`)).status).toBe(404);

  expect(await grantCoursePurchase(db, { courseId: c.courseId, actorId: buyer.id })).toEqual({ granted: true });
  const play = await api(buyer.key, "GET", `/videos/${video.id}/playback?lessonId=${paid.id}`);
  expect(play.status).toBe(200);
  expect(play.json).toMatchObject({ videoId: video.id, kind: "file", contentType: "video/mp4", durationSeconds: 30 });
  expect(play.json.url).toStartWith("/api/videos/stream/");
  const ttl = new Date(play.json.expiresAt).getTime() - Date.now();
  expect(ttl).toBeGreaterThan(3500_000);
  expect(ttl).toBeLessThanOrEqual(3600_000);

  // The link works without a session (players cannot send one), with byte ranges for seeking.
  const whole = await app.fetch(new Request(`${base}${play.json.url}`));
  expect(whole.status).toBe(200);
  expect(new Uint8Array(await whole.arrayBuffer())).toEqual(MP4);
  const part = await app.fetch(new Request(`${base}${play.json.url}`, { headers: { range: "bytes=10-19" } }));
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toBe(`bytes 10-19/${MP4.byteLength}`);
  expect(new Uint8Array(await part.arrayBuffer())).toEqual(MP4.slice(10, 20));
  const tail = await app.fetch(new Request(`${base}${play.json.url}`, { headers: { range: "bytes=-5" } }));
  expect(new Uint8Array(await tail.arrayBuffer())).toEqual(MP4.slice(-5));
  expect((await app.fetch(new Request(`${base}${play.json.url}`, { headers: { range: "bytes=5000-" } }))).status).toBe(416);

  // Expired and forged links are refused.
  const [row] = await db.select().from(schema.videos).where(eq(schema.videos.id, video.id));
  const expired = videoStreamToken(SECRET, { key: row!.providerRef, contentType: "video/mp4" }, Math.floor(Date.now() / 1000) - 1);
  expect((await app.fetch(new Request(`${base}/api/videos/stream/${expired}`))).status).toBe(403);
  const forged = videoStreamToken("not-the-secret", { key: row!.providerRef, contentType: "video/mp4" }, Math.floor(Date.now() / 1000) + 600);
  expect((await app.fetch(new Request(`${base}/api/videos/stream/${forged}`))).status).toBe(403);
});

test("private course locks refuse playback; those who teach always play", async () => {
  const c = await course(app, "private");
  const video = await uploadVideo(c.courseId);
  const l = await lesson(app, c.sectionId, [{ type: "video", videoId: video.id }]);
  await api(s.keys.admin, "POST", `/courses/${c.courseId}/publish`, { lessonIds: [l.id] });
  const outsider = await member("outsider");
  const denied = await api(outsider.key, "GET", `/videos/${video.id}/playback?lessonId=${l.id}`);
  expect(denied.status).toBe(403);
  expect((await api(s.keys.admin, "GET", `/videos/${video.id}/playback?lessonId=${l.id}`)).status).toBe(200);
  expect((await api(s.keys.admin, "GET", `/videos/${video.id}/playback`)).status).toBe(200);
});

test("course attachments: only those who may take the course fetch them, except files a free preview shows", async () => {
  const c = await course(app, "paid");
  const upload = async () => {
    const started = await api(s.keys.admin, "POST", "/uploads", { purpose: "post_attachment", spaceId: c.courseId, contentType: "application/pdf", size: 4, filename: "notes.pdf" });
    await app.fetch(new Request(started.json.uploadUrl, { method: "PUT", headers: started.json.headers, body: new Uint8Array([37, 80, 68, 70]) }));
    return (await api(s.keys.admin, "POST", `/uploads/${started.json.upload.id}/complete`)).json;
  };
  const secret = await upload();
  const shared = await upload();
  const paid = await lesson(app, c.sectionId, [{ type: "file", url: secret.url, title: "Notes" }]);
  const preview = await lesson(app, c.sectionId, [{ type: "text", doc: doc("preview") }], { isPreview: true, resources: [{ kind: "file", title: "Handout", url: shared.url }] });
  await api(s.keys.admin, "POST", `/courses/${c.courseId}/publish`, { lessonIds: [paid.id, preview.id] });
  const buyer = await member("reader");
  const get = (key: string | null, url: string) => app.fetch(new Request(new URL(url, base).href, { headers: key ? { authorization: `Bearer ${key}` } : {} }));
  expect((await get(buyer.key, secret.url)).status).toBe(404);
  expect((await get(null, secret.url)).status).toBe(404);
  expect((await get(buyer.key, shared.url)).status).toBe(200);
  expect((await get(null, shared.url)).status).toBe(404);
  await grantCoursePurchase(db, { courseId: c.courseId, actorId: buyer.id });
  expect((await get(buyer.key, secret.url)).status).toBe(200);

  // A private course's files: only those granted.
  const p = await course(app, "private");
  const started = await api(s.keys.admin, "POST", "/uploads", { purpose: "post_attachment", spaceId: p.courseId, contentType: "application/pdf", size: 4, filename: "p.pdf" });
  await app.fetch(new Request(started.json.uploadUrl, { method: "PUT", headers: started.json.headers, body: new Uint8Array([37, 80, 68, 70]) }));
  const done = (await api(s.keys.admin, "POST", `/uploads/${started.json.upload.id}/complete`)).json;
  expect((await get(buyer.key, done.url)).status).toBe(404);
  expect((await get(s.keys.admin, done.url)).status).toBe(200);
});

test("Stream: tus upload, processing until the signed webhook says ready, then duration and thumbnail fill the lesson; HLS playback", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  // Unique per run: the uid is the video's provider id, unique in the database, which the suite may reuse.
  const uid = `stream-uid-${crypto.randomUUID()}`;
  const state: Record<string, unknown> = { uid, readyToStream: false, status: { state: "inprogress" }, duration: -1 };
  const fakeFetch = (async (url: string) => {
    if (url.includes("direct_user=true")) return new Response(null, { status: 201, headers: { location: "https://upload.example.test/tus/1", "stream-media-id": uid } });
    if (url.endsWith(`/${uid}`)) return Response.json({ success: true, result: state });
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  const stream = streamVideoHost({
    accountId: "acc",
    apiToken: "tok",
    customerCode: "c0de",
    signingKeyId: "kid",
    signingKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    webhookSecret: "whsec",
    fetch: fakeFetch,
  });
  const storage = localStorage({ dir, baseUrl: base, secret: "upload-secret" });
  const hosting: VideoHosting = { primary: stream, hosts: { stream, storage: storageVideoHost({ storage, secret: SECRET }) }, stream };
  const streamApp = createApp(db, [], { secret: SECRET, files: { storage, baseUrl: base }, videos: hosting });
  const sapi = (key: string | null, method: string, p: string, body?: unknown) => call(streamApp, key, method, p, body);

  const c = await course(streamApp, "open");
  const started = await sapi(s.keys.admin, "POST", "/videos", { courseId: c.courseId, filename: "talk.mp4", contentType: "video/mp4", size: 200 * 1024 * 1024 });
  expect(started.status).toBe(200);
  expect(started.json.upload).toEqual({ protocol: "tus", url: "https://upload.example.test/tus/1", headers: { "tus-resumable": "1.0.0" }, chunkSize: 50 * 1024 * 1024 });
  const done = await sapi(s.keys.admin, "POST", `/videos/${started.json.video.id}/complete`, {});
  expect(done.json.status).toBe("processing");
  const l = await lesson(streamApp, c.sectionId, [{ type: "video", videoId: done.json.id }]);
  await sapi(s.keys.admin, "POST", `/courses/${c.courseId}/publish`, { lessonIds: [l.id] });
  expect((await sapi(s.keys.admin, "GET", `/videos/${done.json.id}/playback?lessonId=${l.id}`)).json.data.reason).toBe("VIDEO_NOT_READY");

  // Unsigned webhooks are refused; a signed one marks it ready.
  const body = JSON.stringify({ uid, readyToStream: true, status: { state: "ready" }, duration: 125.2 });
  expect((await streamApp.fetch(new Request(`${base}/api/webhooks/video-stream`, { method: "POST", body }))).status).toBe(401);
  const time = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", "whsec").update(`${time}.${body}`).digest("hex");
  const hook = await streamApp.fetch(new Request(`${base}/api/webhooks/video-stream`, { method: "POST", body, headers: { "webhook-signature": `time=${time},sig1=${sig}` } }));
  expect(hook.status).toBe(200);
  const after = await sapi(s.keys.admin, "GET", `/course-lessons/${l.id}`);
  expect(after.json.blocks[0].durationSeconds).toBe(125);
  expect(after.json.thumbnailUrl).toBe(`/api/videos/${done.json.id}/thumbnail`);
  expect(after.json.videos[0]).toMatchObject({ status: "ready", durationSeconds: 125 });

  const student = await member("watcher");
  const play = await sapi(student.key, "GET", `/videos/${done.json.id}/playback?lessonId=${l.id}`);
  expect(play.status).toBe(200);
  expect(play.json.kind).toBe("hls");
  expect(play.json.url).toMatch(/^https:\/\/customer-c0de\.cloudflarestream\.com\/.+\/manifest\/video\.m3u8$/);
  const thumb = await streamApp.fetch(new Request(`${base}/api/videos/${done.json.id}/thumbnail`));
  expect(thumb.status).toBe(302);
  expect(thumb.headers.get("location")).toMatch(/^https:\/\/customer-c0de\.cloudflarestream\.com\/.+\/thumbnails\/thumbnail\.jpg$/);
});
