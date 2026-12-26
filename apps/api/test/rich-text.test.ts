import { afterAll, beforeAll, expect, test } from "bun:test";
import { issueApiKey } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** Rich text (the TipTap editor's ProseMirror JSON): every write path checks it against one allowlist. */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db);
let s: Awaited<ReturnType<typeof seed>>;
let n = 0;

async function call(key: string, method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://test/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
}

async function member(name: string) {
  const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `${name}${n++}`, displayName: name, role: "member" }).returning();
  return { id: actor!.id, handle: actor!.handle, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

const unsafe = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "点我", marks: [{ type: "link", attrs: { href: "javascript:alert(document.cookie)" } }] }] }] };
const unknownNode = { type: "doc", content: [{ type: "iframe", attrs: { src: "https://evil.example" } }] };
const plain = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

beforeAll(async () => {
  s = await seed(db, `richtext-${Date.now()}`);
});

test("an editor document (heading, list, link, mention, image, embed) is stored without editor extras and notifies the mention", async () => {
  const carol = await member("carol");
  await call(carol.key, "POST", `/spaces/${s.spaces.general.id}/join`);
  const body = {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "本周分享" }] },
      { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "第一点" }] }] }] },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "资料 ", marks: [{ type: "bold" }] },
          { type: "text", text: "在这里", marks: [{ type: "link", attrs: { href: "https://example.com/doc", target: "_blank", rel: "noopener noreferrer nofollow", class: null, title: null } }] },
          { type: "text", text: "，" },
          { type: "mention", attrs: { id: carol.id, label: "carol", mentionSuggestionChar: "@" } },
        ],
      },
      { type: "image", attrs: { src: "https://cdn.example.com/a.png", alt: "a.png", title: null, width: null, height: null } },
      { type: "embed", attrs: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" } },
    ],
  };
  const res = await call(s.keys.member, "POST", `/spaces/${s.spaces.general.id}/posts`, { title: "Rich", body });
  expect(res.status).toBe(200);
  expect(res.json.body.content[2].content[1].marks).toEqual([{ type: "link", attrs: { href: "https://example.com/doc" } }]);
  expect(res.json.body.content[2].content[3]).toEqual({ type: "mention", attrs: { id: carol.id, label: "carol" } });
  expect(res.json.bodyText).toBe("本周分享\n第一点\n资料 在这里，@carol\n[Image]\n[Video] https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  expect((await call(carol.key, "GET", "/notifications?tab=mentions")).json.items.map((x: any) => x.type)).toEqual(["post.mentioned"]);

  // Editing keeps the rules: an unsafe link is refused, the post stays as it was.
  const edit = await call(s.keys.member, "PATCH", `/posts/${res.json.id}`, { body: unsafe });
  expect(edit.status).toBe(400);
  expect(edit.json.data.reason).toBe("RICH_TEXT_UNSAFE_LINK");
  expect((await call(s.keys.member, "GET", `/posts/${res.json.id}`)).json.body.content).toHaveLength(5);
});

test("link preview cards survive post imports and edits, and contribute searchable body text", async () => {
  const importer = await issueApiKey(db, { actorId: s.actors.admin.id, name: "preview importer", scopes: { actions: ["import.write"] } });
  const card = { type: "linkCard", attrs: { url: `/spaces/${s.spaces.general.id}`, title: "Preview title", description: "Preview description", image: "https://cdn.example.com/preview.png", siteName: "Example" } };
  const body = { type: "doc", content: [card] };
  const imported = await call(importer, "POST", "/import/posts", { spaceId: s.spaces.general.id, authorId: s.actors.member.id, body });
  expect(imported.status).toBe(200);
  expect(imported.json.body).toEqual(body);
  expect(imported.json.bodyText).toContain("Preview title");
  expect(imported.json.bodyText).toContain("Preview description");
  const search = await call(s.keys.member, "GET", "/search?q=description&type=posts");
  expect(search.status).toBe(200);
  expect(search.json.groups.find((group: any) => group.type === "posts").items.map((item: any) => item.id)).toContain(imported.json.id);
  const edited = await call(s.keys.member, "PATCH", `/posts/${imported.json.id}`, { body });
  expect(edited.status).toBe(200);
  expect((await call(s.keys.member, "GET", `/posts/${imported.json.id}`)).json.body).toEqual(body);
  for (const url of ["//evil.example/path", "/\\evil.example/path", "/posts/\nredirect"]) {
    const refused = await call(s.keys.member, "PATCH", `/posts/${imported.json.id}`, { body: { type: "doc", content: [{ ...card, attrs: { ...card.attrs, url } }] } });
    expect(refused.status).toBe(400);
    expect(refused.json.data.reason).toBe("RICH_TEXT_UNSAFE_LINK");
  }
});

test("posts, comments, chat, rules, the About text, lessons and imports refuse unknown nodes and javascript: links", async () => {
  const post = (await call(s.keys.member, "POST", `/spaces/${s.spaces.general.id}/posts`, { body: plain("hi") })).json;
  const room = (await call(s.keys.member, "POST", "/conversations/dm", { actorId: s.actors.admin.id })).json;
  const importer = await issueApiKey(db, { actorId: s.actors.admin.id, name: "importer", scopes: { actions: ["import.write"] } });
  const course = (await call(s.keys.admin, "POST", "/courses", { name: `Course ${n++}` })).json;
  const section = (await call(s.keys.admin, "POST", `/courses/${course.id}/sections`, { title: "One" })).json;
  const writes = (body: unknown) => [
    call(s.keys.member, "POST", `/spaces/${s.spaces.general.id}/posts`, { body }),
    call(s.keys.member, "POST", `/posts/${post.id}/comments`, { body }),
    call(s.keys.member, "POST", `/conversations/${room.id}/messages`, { body }),
    call(s.keys.admin, "PUT", "/community/rules", { rules: body }),
    call(s.keys.admin, "PUT", "/onboarding/settings", { about: body }),
    call(s.keys.admin, "POST", `/course-sections/${section.id}/lessons`, { title: "L", blocks: [{ type: "text", doc: body }] }),
    call(importer, "POST", "/import/posts", { spaceId: s.spaces.general.id, authorId: s.actors.member.id, body }),
  ];
  for (const res of await Promise.all(writes(unsafe))) {
    expect(res.status).toBe(400);
    expect(res.json.data.reason).toBe("RICH_TEXT_UNSAFE_LINK");
  }
  for (const res of await Promise.all(writes(unknownNode))) {
    expect(res.status).toBe(400);
    expect(res.json.data.reason).toBe("RICH_TEXT_INVALID");
  }
  const huge = await call(s.keys.member, "POST", `/posts/${post.id}/comments`, { body: plain("长".repeat(210_000)) });
  expect(huge.status).toBe(400);
  expect(huge.json.data.reason).toBe("RICH_TEXT_TOO_LARGE");
  const foreignEmbed = await call(s.keys.member, "POST", `/conversations/${room.id}/messages`, { body: { type: "doc", content: [{ type: "embed", attrs: { url: "https://evil.example/v/1" } }] } });
  expect(foreignEmbed.json.data.reason).toBe("RICH_TEXT_EMBED_NOT_ALLOWED");
});

test("agents through MCP get the same checks", async () => {
  const res = await app.fetch(
    new Request("http://test/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${s.keys.admin}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "posts_create", arguments: { spaceId: s.spaces.general.id, body: unsafe } } }),
    }),
  );
  const json = (await res.json()) as any;
  expect(json.result.isError).toBe(true);
  expect(JSON.stringify(json.result.content)).toContain("http(s) or mailto");
});

test("the About text is rich text; its plain text is the description, also for visitors", async () => {
  const about = { type: "doc", content: [{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "欢迎" }] }, { type: "paragraph", content: [{ type: "text", text: "一起学习" }] }] };
  const saved = await call(s.keys.admin, "PUT", "/onboarding/settings", { about });
  expect(saved.status).toBe(200);
  expect(saved.json.about).toEqual(about);
  expect(saved.json.description).toBe("欢迎\n一起学习");
  const community = (await db.query.communities.findFirst({ where: (c, { eq }) => eq(c.id, s.communityId) }))!;
  const visitor = await app.fetch(new Request(`http://test/api/public/about?community=${community.slug}`));
  expect(((await visitor.json()) as any).about).toEqual(about);
  // Plain text (older apps, agents) replaces it.
  const plainAbout = await call(s.keys.admin, "PUT", "/onboarding/settings", { description: "只是文字" });
  expect(plainAbout.json.about).toBeNull();
  expect(plainAbout.json.description).toBe("只是文字");
});

afterAll(() => db.$client.end());
