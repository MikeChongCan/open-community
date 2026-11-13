import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** Design review (#18): bookmarks as a feed filter, and the admin community settings (brand colour, top bar space). */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
let app: ReturnType<typeof createApp>;
let s: Awaited<ReturnType<typeof seed>>;
let slug: string;

async function call(key: string | null, method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://test${path.startsWith("/api/") ? path : `/api/v1${path}`}`, {
      method,
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
}

const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const post = async (key: string, spaceId: string, title: string) => {
  const res = await call(key, "POST", `/spaces/${spaceId}/posts`, { title, body: doc(title) });
  expect(res.status).toBe(200);
  return res.json.id as string;
};

beforeAll(async () => {
  slug = `design-${Date.now()}`;
  s = await seed(db, slug);
  app = createApp(db, [], {});
}, 120_000);

afterAll(async () => {
  await db.delete(schema.communities).where(eq(schema.communities.slug, slug)).catch(() => {});
});

test("bookmarks: add and remove, the feed's 已收藏 filter, and no bookmarking what you cannot see", async () => {
  const general = await post(s.keys.admin, s.spaces.general.id, "收藏我");
  const intros = await post(s.keys.admin, s.spaces.intros.id, "不收藏");
  const staff = await post(s.keys.admin, s.spaces.staff.id, "员工帖");

  expect((await call(s.keys.member, "PUT", `/posts/${general}/bookmark`)).json).toEqual({ bookmarked: true });
  // Idempotent.
  expect((await call(s.keys.member, "PUT", `/posts/${general}/bookmark`)).json).toEqual({ bookmarked: true });
  const saved = await call(s.keys.member, "GET", "/feed?bookmarked=true");
  expect(saved.status).toBe(200);
  expect(saved.json.items.map((p: { id: string }) => p.id)).toEqual([general]);
  expect((await call(s.keys.member, "GET", "/feed")).json.items.map((p: { id: string }) => p.id)).toContain(intros);

  // A secret space the member is not in: as if the post did not exist.
  expect((await call(s.keys.member, "PUT", `/posts/${staff}/bookmark`)).status).toBe(404);

  // Bookmarks are private: the admin's 已收藏 is empty.
  expect((await call(s.keys.admin, "GET", "/feed?bookmarked=true")).json.items).toEqual([]);

  // A bookmarked post whose space later becomes secret drops out of the list.
  await call(s.keys.member, "PUT", `/posts/${intros}/bookmark`);
  await db.update(schema.spaces).set({ visibility: "secret" }).where(eq(schema.spaces.id, s.spaces.general.id));
  await db.delete(schema.spaceMembers).where(eq(schema.spaceMembers.spaceId, s.spaces.general.id));
  expect((await call(s.keys.member, "GET", "/feed?bookmarked=true")).json.items.map((p: { id: string }) => p.id)).toEqual([intros]);
  await db.update(schema.spaces).set({ visibility: "open" }).where(eq(schema.spaces.id, s.spaces.general.id));

  expect((await call(s.keys.member, "DELETE", `/posts/${intros}/bookmark`)).json).toEqual({ bookmarked: false });
  expect((await call(s.keys.member, "GET", "/feed?bookmarked=true")).json.items.map((p: { id: string }) => p.id)).not.toContain(intros);
});

test("community settings: admins only, brand colour must be readable on white, no secret space in the top bar", async () => {
  expect((await call(s.keys.member, "GET", "/community/settings")).status).toBe(403);
  expect((await call(s.keys.member, "PUT", "/community/settings", { name: "被改了" })).status).toBe(403);

  const current = await call(s.keys.admin, "GET", "/community/settings");
  expect(current.status).toBe(200);
  expect(current.json).toMatchObject({ slug, brandColor: null, defaultLanguage: "zh-CN", topBarSpaceId: null });

  // Yellow on white is about 1.1:1: refused.
  expect((await call(s.keys.admin, "PUT", "/community/settings", { brandColor: "#FFE14D" })).status).toBe(400);
  expect((await call(s.keys.admin, "PUT", "/community/settings", { brandColor: "blue" })).status).toBe(400);
  expect((await call(s.keys.admin, "PUT", "/community/settings", { topBarSpaceId: s.spaces.staff.id })).status).toBe(400);

  const saved = await call(s.keys.admin, "PUT", "/community/settings", { name: "知了社区", brandColor: "#0f766e", defaultLanguage: "en", topBarSpaceId: s.spaces.intros.id });
  expect(saved.status).toBe(200);
  expect(saved.json).toMatchObject({ name: "知了社区", brandColor: "#0F766E", defaultLanguage: "en", topBarSpaceId: s.spaces.intros.id });

  // Members see the pinned space and the colour; the public About page shows the colour but not the space.
  const about = await call(s.keys.member, "GET", "/community/about");
  expect(about.json.brandColor).toBe("#0F766E");
  expect(about.json.topBarSpace).toMatchObject({ id: s.spaces.intros.id });
  const pub = await call(null, "GET", `/api/public/about?community=${slug}`);
  expect(pub.status).toBe(200);
  expect(pub.json.brandColor).toBe("#0F766E");
  expect(pub.json.topBarSpaceId).toBeUndefined();
  expect(pub.json.topBarSpace).toBeUndefined();

  // Back to the default colour.
  expect((await call(s.keys.admin, "PUT", "/community/settings", { brandColor: null })).json.brandColor).toBeNull();
});
