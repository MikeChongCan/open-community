import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createAuth } from "@terminus/auth";
import { createDb } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

setDefaultTimeout(60_000);

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const origin = "http://localhost:5173";
let a: Awaited<ReturnType<typeof seed>>;
let b: Awaited<ReturnType<typeof seed>>;
let app: ReturnType<typeof createApp>;
let slugB = "";

type Auth = { cookie?: string; key?: string };
const call = async (auth: Auth, method: string, path: string, body?: unknown) => {
  const res = await app.fetch(
    new Request(`http://test/api/v1${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { "content-type": "application/json", origin, ...(auth.cookie ? { cookie: auth.cookie } : {}), ...(auth.key ? { authorization: `Bearer ${auth.key}` } : {}) },
    }),
  );
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
};
const authPost = (path: string, body: unknown) =>
  app.fetch(new Request(`http://test/api/auth${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin } }));
const cookieOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const publish = (key: string, spaceId: string, title: string) => call({ key }, "POST", `/spaces/${spaceId}/posts`, { title, body: doc(title) });
const unreadOf = async (key: string, spaceId: string) => (await call({ key }, "GET", "/spaces")).json.spaces.find((x: any) => x.id === spaceId).unreadCount;

beforeAll(async () => {
  const t = Date.now();
  a = await seed(db, `unread-a-${t}`);
  b = await seed(db, `unread-b-${t}`);
  const auth = createAuth({ db, baseURL: "http://test", secret: "test-secret-test-secret-test-secret", trustedOrigins: [origin], communitySlug: `unread-a-${t}` });
  app = createApp(db, [], { auth, corsOrigins: [origin] });
  slugB = (await call({ cookie: cookieOf(await authPost("/sign-in/email", b.logins.admin)) }, "GET", "/me")).json.community.slug;
});

test("posts by others count as unread per space until the member opens it; own posts never count", async () => {
  const { general, intros } = a.spaces;
  expect(await unreadOf(a.keys.member, general.id)).toBe(0);
  await publish(a.keys.admin, general.id, "one");
  await publish(a.keys.admin, general.id, "two");
  await publish(a.keys.member, general.id, "mine");
  expect(await unreadOf(a.keys.member, general.id)).toBe(2);
  expect(await unreadOf(a.keys.member, intros.id)).toBe(0);
  expect(await unreadOf(a.keys.admin, general.id)).toBe(1);

  expect((await call({ key: a.keys.member }, "POST", `/spaces/${general.id}/read`)).json).toEqual({ ok: true });
  expect(await unreadOf(a.keys.member, general.id)).toBe(0);
  await publish(a.keys.admin, general.id, "three");
  expect(await unreadOf(a.keys.member, general.id)).toBe(1);
});

test("drafts do not count, the count is capped, and spaces the member cannot read are not found", async () => {
  const space = (await call({ key: a.keys.admin }, "POST", "/spaces", { name: "Busy", type: "posts", visibility: "open" })).json;
  const draft = await call({ key: a.keys.admin }, "POST", `/spaces/${space.id}/posts`, { title: "draft", body: doc("d"), draft: true });
  expect(draft.status).toBe(200);
  expect(await unreadOf(a.keys.member, space.id)).toBe(0);
  for (let i = 0; i < 101; i++) await publish(a.keys.admin, space.id, `p${i}`);
  expect(await unreadOf(a.keys.member, space.id)).toBe(99);

  const secret = (await call({ key: a.keys.admin }, "POST", "/spaces", { name: "Hidden", type: "posts", visibility: "secret" })).json;
  expect((await call({ key: a.keys.member }, "POST", `/spaces/${secret.id}/read`)).status).toBe(404);
});

test("chat spaces count messages after the read marker", async () => {
  const chat = (await call({ key: a.keys.admin }, "POST", "/spaces", { name: "Lounge", type: "chat", visibility: "open" })).json;
  await call({ key: a.keys.member }, "POST", `/spaces/${chat.id}/join`);
  const room = (await call({ key: a.keys.admin }, "GET", `/spaces/${chat.id}/chat`)).json;
  await call({ key: a.keys.admin }, "POST", `/conversations/${room.id}/messages`, { body: doc("hello") });
  expect(await unreadOf(a.keys.member, chat.id)).toBe(1);
  await call({ key: a.keys.member }, "POST", `/conversations/${room.id}/read`, {});
  expect(await unreadOf(a.keys.member, chat.id)).toBe(0);
});

test("me.communities flags a community with something unread, and opening the space clears it", async () => {
  const email = `dot-${Date.now()}@example.com`;
  const person = { cookie: cookieOf(await authPost("/sign-up/email", { email, password: "password123", name: "Dot" })) };
  expect((await call(person, "GET", "/me/communities")).json.items.map((c: any) => c.hasUnread)).toEqual([false]);
  await call(person, "POST", "/communities/join", { slug: slugB });
  await publish(b.keys.admin, b.spaces.general.id, "welcome");
  const items = () => call(person, "GET", "/me/communities").then((r) => r.json.items as { id: string; hasUnread: boolean }[]);
  expect((await items()).map((c) => [c.id === b.communityId, c.hasUnread])).toEqual([[false, false], [true, true]]);
  await call(person, "POST", `/spaces/${b.spaces.general.id}/read`);
  expect((await items()).every((c) => !c.hasUnread)).toBe(true);
});
