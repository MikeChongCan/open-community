import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { fileUrl, issueApiKey, localStorage, purgeAbandonedUploads, s3Storage } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/**
 * Uploads: signed upload URLs per purpose with type and size limits, the local storage PUT, completion checks, and who may
 * fetch a file (public avatars and logos; space, chat and submission files only for those who can see them). Agents need
 * the uploads scope by name.
 */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const base = "http://test";
let dir: string;
let app: ReturnType<typeof createApp>;
let s: Awaited<ReturnType<typeof seed>>;
let admin: string;
let n = 0;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);

async function call(key: string | null, method: string, p: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`${base}/api/v1${p}`, {
      method,
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
}

/** Uploads on local storage are same-origin paths (`/files/…`); fetched here against the API's address. */
const fetchFile = (key: string | null, url: string) => app.fetch(new Request(new URL(url, base).href, { headers: key ? { authorization: `Bearer ${key}` } : {} }));

async function member(name: string, opts: { kind?: "human" | "agent"; scopes?: string[] } = {}) {
  const [actor] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: opts.kind ?? "human", handle: `${name}${n++}`, displayName: name })
    .returning();
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: opts.scopes ?? ["*"] } }) };
}

/** Starts, PUTs and completes an upload; returns the completed upload. */
async function upload(key: string, input: Record<string, unknown>, bytes: Uint8Array = PNG) {
  const started = await call(key, "POST", "/uploads", { contentType: "image/png", size: bytes.byteLength, filename: "a.png", ...input });
  expect(started.status).toBe(200);
  const put = await app.fetch(new Request(started.json.uploadUrl, { method: "PUT", headers: started.json.headers, body: bytes }));
  expect(put.status).toBe(200);
  const done = await call(key, "POST", `/uploads/${started.json.upload.id}/complete`);
  expect(done.status).toBe(200);
  return done.json;
}

beforeAll(async () => {
  s = await seed(db, `uploads-${Date.now()}`);
  admin = s.keys.admin;
  dir = await mkdtemp(path.join(tmpdir(), "terminus-uploads-"));
  app = createApp(db, [], { files: { storage: localStorage({ dir, baseUrl: base, secret: "upload-secret" }), baseUrl: base } });
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  await db.$client.end();
});

test("avatars: limits and types per purpose; the file is public and served with safe headers", async () => {
  const ann = await member("ann");
  expect((await call(ann.key, "POST", "/uploads", { purpose: "avatar", contentType: "image/svg+xml", size: 100, filename: "x.svg" })).status).toBe(400);
  expect((await call(ann.key, "POST", "/uploads", { purpose: "avatar", contentType: "application/pdf", size: 100, filename: "x.pdf" })).status).toBe(400);
  const big = await call(ann.key, "POST", "/uploads", { purpose: "avatar", contentType: "image/png", size: 6 * 1024 * 1024, filename: "big.png" });
  expect(big.status).toBe(400);
  expect(big.json.message).toContain("5 MB");
  // The image cap holds even where other files may be larger.
  expect((await call(ann.key, "POST", "/uploads", { purpose: "post_attachment", spaceId: s.spaces.general.id, contentType: "image/png", size: 11 * 1024 * 1024, filename: "a.png" })).status).toBe(400);
  expect((await call(ann.key, "POST", "/uploads", { purpose: "post_attachment", spaceId: s.spaces.general.id, contentType: "application/pdf", size: 30 * 1024 * 1024, filename: "a.pdf" })).status).toBe(400);

  const avatar = await upload(ann.key, { purpose: "avatar", filename: "我的头像.png" });
  expect(avatar).toMatchObject({ purpose: "avatar", status: "ready", contentType: "image/png", size: PNG.byteLength, filename: "我的头像.png" });
  // Stored as a same-origin path, so it survives a change of the API's host.
  expect(avatar.url).toMatch(new RegExp(`^/files/public/${s.communityId}/[0-9a-f-]{36}\\.png$`));
  const res = await fetchFile(null, avatar.url);
  expect(res.status).toBe(200);
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
  expect(res.headers.get("content-type")).toBe("image/png");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("content-disposition")).toContain("inline");
  // The path works as an avatar, and so does an absolute URL of this server stored before uploads became paths.
  expect((await call(ann.key, "PATCH", "/me/profile", { avatarUrl: avatar.url })).json.avatarUrl).toBe(avatar.url);
  expect((await call(ann.key, "PATCH", "/me/profile", { avatarUrl: `${base}${avatar.url}` })).json.avatarUrl).toBe(`${base}${avatar.url}`);
  expect((await fetchFile(null, `${base}${avatar.url}`)).status).toBe(200);
});

test("the signed PUT: wrong signature, type or size is refused, and completion checks what arrived", async () => {
  const ann = await member("ann");
  const started = (await call(ann.key, "POST", "/uploads", { purpose: "avatar", contentType: "image/png", size: PNG.byteLength, filename: "a.png" })).json;
  const url = new URL(started.uploadUrl);
  // Not there yet.
  expect((await call(ann.key, "POST", `/uploads/${started.upload.id}/complete`)).status).toBe(400);
  const forged = new URL(url);
  forged.searchParams.set("size", "99999999");
  expect((await app.fetch(new Request(forged.toString(), { method: "PUT", headers: started.headers, body: PNG }))).status).toBe(403);
  expect((await app.fetch(new Request(url.toString(), { method: "PUT", headers: { "content-type": "text/html" }, body: PNG }))).status).toBe(400);
  expect((await app.fetch(new Request(url.toString(), { method: "PUT", headers: started.headers, body: new Uint8Array(PNG.byteLength + 1) }))).status).toBe(413);
  // Someone else cannot complete it; a pending upload is not served.
  const bo = await member("bo");
  expect((await call(bo.key, "POST", `/uploads/${started.upload.id}/complete`)).status).toBe(404);
  expect((await fetchFile(ann.key, started.upload.url)).status).toBe(404);
  // An expired link is refused.
  const expired = localStorage({ dir, baseUrl: base, secret: "upload-secret", now: () => Date.now() - 3_600_000 });
  const old = await expired.presignPut(new URL(started.upload.url, base).pathname.slice("/files/".length), { contentType: "image/png", size: PNG.byteLength }, 60);
  expect((await app.fetch(new Request(old.url, { method: "PUT", headers: old.headers, body: PNG }))).status).toBe(403);
});

test("community logo: admins only", async () => {
  const ann = await member("ann");
  expect((await call(ann.key, "POST", "/uploads", { purpose: "community_logo", contentType: "image/png", size: 10, filename: "logo.png" })).status).toBe(403);
  const logo = await upload(admin, { purpose: "community_logo" });
  expect((await fetchFile(null, logo.url)).status).toBe(200);
  expect((await call(admin, "PUT", "/community/settings", { logoUrl: logo.url })).status).toBe(200);
});

test("space files: uploading needs write access; a secret space's image is not served to non-members, anonymous visitors or other communities", async () => {
  const ann = await member("ann");
  // Not a member of the secret staff space: cannot upload there (and it does not exist for them).
  expect((await call(ann.key, "POST", "/uploads", { purpose: "post_image", spaceId: s.spaces.staff.id, contentType: "image/png", size: 10, filename: "a.png" })).status).toBe(404);
  expect((await call(ann.key, "POST", "/uploads", { purpose: "post_image", contentType: "image/png", size: 10, filename: "a.png" })).status).toBe(400);
  const secret = await upload(admin, { purpose: "post_image", spaceId: s.spaces.staff.id });
  expect(secret.url).toContain("/files/private/");
  expect((await fetchFile(admin, secret.url)).status).toBe(200);
  expect((await fetchFile(ann.key, secret.url)).status).toBe(404);
  expect((await fetchFile(null, secret.url)).status).toBe(404);
  const other = await seed(db, `uploads-other-${Date.now()}`);
  expect((await fetchFile(other.keys.admin, secret.url)).status).toBe(404);
  // Members of the space can see it once added.
  await db.insert(schema.spaceMembers).values({ spaceId: s.spaces.staff.id, actorId: ann.id });
  expect((await fetchFile(ann.key, secret.url)).status).toBe(200);

  // In an open space, any member sees post images, and they go into a post's body.
  await db.insert(schema.spaceMembers).values({ spaceId: s.spaces.general.id, actorId: ann.id });
  const cover = await upload(ann.key, { purpose: "post_cover", spaceId: s.spaces.general.id });
  const pdf = new TextEncoder().encode("%PDF-1.4 test");
  const file = await upload(ann.key, { purpose: "post_attachment", spaceId: s.spaces.general.id, contentType: "application/pdf", filename: "讲义.pdf" }, pdf);
  const post = await call(ann.key, "POST", `/spaces/${s.spaces.general.id}/posts`, {
    body: { type: "doc", content: [{ type: "image", attrs: { src: cover.url } }, { type: "file", attrs: { url: file.url, name: "讲义.pdf", size: pdf.byteLength, contentType: "application/pdf" } }] },
    coverUrl: cover.url,
  });
  expect(post.status).toBe(200);
  expect(post.json.bodyText).toBe("[Image]\n[File] 讲义.pdf");
  // The paths are kept as they are, so the post's images and files follow the API to a new host.
  expect(post.json.coverUrl).toBe(cover.url);
  expect(post.json.body.content.map((n: any) => n.attrs.src ?? n.attrs.url)).toEqual([cover.url, file.url]);
  const bo = await member("bo");
  await db.insert(schema.spaceMembers).values({ spaceId: s.spaces.general.id, actorId: bo.id });
  const res = await fetchFile(bo.key, file.url);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-disposition")).toContain("filename*=UTF-8''%E8%AE%B2%E4%B9%89.pdf");
});

test("covers: a private course's cover and an agent's avatar are public, set by an admin; strangers to the space cannot upload one", async () => {
  const course = await call(admin, "POST", "/courses", { name: `Cover ${Date.now()}`, visibility: "private" });
  expect(course.status).toBe(200);
  const cover = await upload(admin, { purpose: "cover", spaceId: course.json.id });
  expect(cover.url).toContain("/files/public/");
  // Catalog cards and lock screens show it to people who are not in the course, and to visitors.
  expect((await fetchFile(null, cover.url)).status).toBe(200);
  expect((await call(admin, "PATCH", `/courses/${course.json.id}`, { coverUrl: cover.url })).json.coverUrl).toBe(cover.url);
  const ann = await member("ann");
  expect((await call(ann.key, "POST", "/uploads", { purpose: "cover", spaceId: course.json.id, contentType: "image/png", size: 10, filename: "a.png" })).status).toBe(403);
  expect((await call(ann.key, "POST", "/uploads", { purpose: "cover", spaceId: s.spaces.staff.id, contentType: "image/png", size: 10, filename: "a.png" })).status).toBe(404);
  // An admin's avatar upload goes onto an agent's profile.
  const avatar = await upload(admin, { purpose: "avatar" });
  expect((await call(admin, "PATCH", `/agents/${s.actors.agent.id}`, { avatarUrl: avatar.url })).json.avatarUrl).toBe(avatar.url);
});

test("chat attachments: only the conversation's participants", async () => {
  const ann = await member("ann");
  const bo = await member("bo");
  const dm = await call(admin, "POST", "/conversations/dm", { actorId: ann.id });
  expect(dm.status).toBe(200);
  expect((await call(bo.key, "POST", "/uploads", { purpose: "chat_attachment", roomId: dm.json.id, contentType: "image/png", size: 10, filename: "a.png" })).status).toBe(404);
  const att = await upload(admin, { purpose: "chat_attachment", roomId: dm.json.id, contentType: "text/plain", filename: "notes.txt" }, new TextEncoder().encode("hello"));
  expect((await fetchFile(ann.key, att.url)).status).toBe(200);
  expect((await fetchFile(bo.key, att.url)).status).toBe(404);
  // Not an image: downloaded, never rendered inline.
  expect((await fetchFile(ann.key, att.url)).headers.get("content-disposition")).toStartWith("attachment");
});

test("assignment files: the student starts a draft by attaching; instructors see it once submitted, classmates never (instructors-only)", async () => {
  const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
  const course = await call(admin, "POST", "/courses", { name: `Uploads ${n++}`, visibility: "open" });
  const section = await call(admin, "POST", `/courses/${course.json.id}/sections`, { title: "一" });
  const block = { id: "as1", type: "assignment", title: "作业", instructions: doc("交作业"), dueAt: null, visibility: "instructors" };
  const lesson = await call(admin, "POST", `/course-sections/${section.json.id}/lessons`, { title: "课", blocks: [block] });
  expect((await call(admin, "POST", `/courses/${course.json.id}/publish`, { lessonIds: [lesson.json.id] })).status).toBe(200);
  const ann = await member("ann");
  const bo = await member("bo");
  // Instructors do not submit.
  expect((await call(admin, "POST", "/uploads", { purpose: "assignment_submission", lessonId: lesson.json.id, blockId: "as1", contentType: "image/png", size: 10, filename: "a.png" })).status).toBe(403);
  const pdf = new TextEncoder().encode("%PDF-1.4 homework");
  const work = await upload(ann.key, { purpose: "assignment_submission", lessonId: lesson.json.id, blockId: "as1", contentType: "application/pdf", filename: "作业.pdf" }, pdf);
  // A draft: only the student.
  expect((await fetchFile(ann.key, work.url)).status).toBe(200);
  expect((await fetchFile(admin, work.url)).status).toBe(404);
  // A submission of only the file is not empty.
  const submitted = await call(ann.key, "PUT", `/course-lessons/${lesson.json.id}/assignments/as1/submission`, {
    body: { type: "doc", content: [{ type: "file", attrs: { url: work.url, name: "作业.pdf", size: pdf.byteLength, contentType: "application/pdf" } }] },
    submit: true,
  });
  expect(submitted.status).toBe(200);
  expect((await fetchFile(admin, work.url)).status).toBe(200);
  expect((await fetchFile(bo.key, work.url)).status).toBe(404);
});

test("agents need the uploads scope by name; a catch-all key is not enough", async () => {
  const wildcard = await member("bot", { kind: "agent", scopes: ["*"] });
  await db.insert(schema.spaceMembers).values({ spaceId: s.spaces.general.id, actorId: wildcard.id });
  const res = await call(wildcard.key, "POST", "/uploads", { purpose: "post_image", spaceId: s.spaces.general.id, contentType: "image/png", size: 10, filename: "a.png" });
  expect(res.status).toBe(403);
  expect(res.json.message).toContain("uploads.create");
  const scoped = await member("bot", { kind: "agent", scopes: ["posts.*", "uploads.create"] });
  await db.insert(schema.spaceMembers).values({ spaceId: s.spaces.general.id, actorId: scoped.id });
  expect((await upload(scoped.key, { purpose: "post_image", spaceId: s.spaces.general.id })).status).toBe("ready");
  // People's keys follow the usual scopes.
  const reader = await member("reader", { scopes: ["posts.read"] });
  expect((await call(reader.key, "POST", "/uploads", { purpose: "avatar", contentType: "image/png", size: 10, filename: "a.png" })).status).toBe(403);
});

test("abandoned uploads are purged after a day", async () => {
  const ann = await member("ann");
  const started = (await call(ann.key, "POST", "/uploads", { purpose: "avatar", contentType: "image/png", size: PNG.byteLength, filename: "a.png" })).json;
  const storage = localStorage({ dir, baseUrl: base, secret: "upload-secret" });
  expect(await purgeAbandonedUploads(db, storage)).toBe(0);
  expect(await purgeAbandonedUploads(db, storage, new Date(Date.now() + 2 * 86_400_000))).toBeGreaterThan(0);
  expect(await db.select().from(schema.uploads).where(eq(schema.uploads.id, started.upload.id))).toHaveLength(0);
});

test("S3: presigned PUT signs type and length; stat, delete and private downloads are signed requests", async () => {
  const calls: Request[] = [];
  const fetch = (async (input: Request) => {
    calls.push(input);
    return input.method === "HEAD" ? new Response(null, { status: 200, headers: { "content-length": "16", "content-type": "image/png" } }) : new Response(null, { status: 204 });
  }) as unknown as typeof globalThis.fetch;
  const s3 = s3Storage({ endpoint: "https://acc.r2.cloudflarestorage.com", bucket: "files", accessKeyId: "AKID", secretAccessKey: "SECRET", publicUrl: "https://cdn.test", fetch });
  const key = `private/${s.communityId}/${Bun.randomUUIDv7()}.png`;
  const put = await s3.presignPut(key, { contentType: "image/png", size: 16 }, 900);
  const url = new URL(put.url);
  expect(url.origin + url.pathname).toBe(`https://acc.r2.cloudflarestorage.com/files/${key}`);
  expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
  expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host");
  expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
  expect(put.headers).toEqual({ "content-type": "image/png" });
  expect(await s3.stat(key)).toEqual({ size: 16, contentType: "image/png" });
  expect(calls[0]!.headers.get("authorization")).toStartWith("AWS4-HMAC-SHA256 Credential=AKID/");
  await s3.delete(key);
  expect(calls[1]!.method).toBe("DELETE");
  const download = new URL((await s3.downloadUrl(key, { contentType: "image/png", filename: "a.png", public: false, inline: true }))!);
  expect(download.searchParams.get("X-Amz-Expires")).toBe("300");
  expect(download.searchParams.get("response-content-disposition")).toContain("inline");
  // Public files go to the public URL; a private key never does.
  const publicKey = key.replace("private/", "public/");
  expect(await s3.downloadUrl(publicKey, { contentType: "image/png", filename: "a.png", public: true, inline: true })).toBe(`https://cdn.test/${publicKey}`);
  // Uploads to S3 keep the API's absolute address; files on the API's disk are same-origin paths.
  expect(fileUrl({ storage: s3, baseUrl: base }, key)).toBe(`${base}/files/${key}`);
  expect(fileUrl({ storage: localStorage({ dir, baseUrl: base, secret: "upload-secret" }), baseUrl: base }, key)).toBe(`/files/${key}`);
});
