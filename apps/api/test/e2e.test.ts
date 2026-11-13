import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db);
let s: Awaited<ReturnType<typeof seed>>;

const doc = (text: string, mention?: { id: string; label: string }) => ({
  type: "doc" as const,
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text }, ...(mention ? [{ type: "mention", attrs: mention }] : [])],
    },
  ],
});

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

async function mcp(key: string, method: string, params: unknown) {
  const res = await app.fetch(
    new Request("http://test/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  return (await res.json()) as any;
}

beforeAll(async () => {
  s = await seed(db, `test-${Date.now()}`);
});

describe("REST (OpenAPI)", () => {
  test("rejects missing credentials", async () => {
    const res = await app.fetch(new Request("http://test/api/v1/me"));
    expect(res.status).toBe(401);
  });

  test("serves the OpenAPI document", async () => {
    const res = await app.fetch(new Request("http://test/api/v1/openapi.json"));
    const spec = (await res.json()) as any;
    expect(spec.paths["/spaces/{spaceId}/posts"].post).toBeDefined();
  });

  test("query-string pagination", async () => {
    for (const t of ["one", "two", "three"]) {
      await call(s.keys.member, "POST", `/spaces/${s.spaces.intros.id}/posts`, { body: doc(t) });
    }
    const first = await call(s.keys.member, "GET", `/spaces/${s.spaces.intros.id}/posts?limit=2`);
    expect(first.status).toBe(200);
    expect(first.json.items).toHaveLength(2);
    const second = await call(s.keys.member, "GET", `/spaces/${s.spaces.intros.id}/posts?limit=2&cursor=${first.json.nextCursor}`);
    expect(second.json.items.map((p: any) => p.bodyText)).toEqual(["one"]);
    expect(second.json.nextCursor).toBeNull();
    expect((await call(s.keys.member, "GET", "/feed?limit=500")).status).toBe(400);
  });

  test("hides secret spaces from members", async () => {
    const { json } = await call(s.keys.member, "GET", "/spaces");
    expect(json.spaces.map((x: any) => x.slug)).toEqual(["general", "introductions"]);
    const admin = await call(s.keys.admin, "GET", "/spaces");
    expect(admin.json.spaces).toHaveLength(3);
  });

  test("post → comment → reaction → notifications", async () => {
    const post = await call(s.keys.member, "POST", `/spaces/${s.spaces.general.id}/posts`, {
      title: "Hello world",
      body: doc("First post, hi "),
    });
    expect(post.status).toBe(200);
    expect(post.json.author.handle).toBe("mia");

    const feed = await call(s.keys.admin, "GET", "/feed");
    expect(feed.json.items[0].id).toBe(post.json.id);

    const comment = await call(s.keys.admin, "POST", `/posts/${post.json.id}/comments`, {
      body: doc("Welcome! ", { id: s.actors.agent.id, label: "guide" }),
    });
    expect(comment.status).toBe(200);

    const reacted = await call(s.keys.admin, "POST", "/reactions", { subjectType: "post", subjectId: post.json.id });
    expect(reacted.json.reacted).toBe(true);

    const got = await call(s.keys.member, "GET", `/posts/${post.json.id}`);
    expect(got.json.commentCount).toBe(1);
    expect(got.json.reactions).toEqual([{ emoji: "👍", count: 1, reactedByMe: false }]);

    const notes = await call(s.keys.member, "GET", "/notifications");
    expect(notes.json.items.map((n: any) => n.type).sort()).toEqual(["post.commented", "post.reacted"]);
  });
});

describe("agents", () => {
  test("API key scopes limit spaces and actions", async () => {
    const spaces = await call(s.keys.agent, "GET", "/spaces");
    expect(spaces.json.spaces.map((x: any) => x.slug)).toEqual(["introductions"]);

    const denied = await call(s.keys.agent, "POST", `/spaces/${s.spaces.intros.id}/posts`, { body: doc("hi") });
    expect(denied.status).toBe(403);
  });

  test("MCP exposes the contract as tools and acts with the agent's identity", async () => {
    const list = await mcp(s.keys.agent, "tools/list", {});
    const names = list.result.tools.map((t: any) => t.name);
    expect(names).toContain("posts_create");
    expect(names).toContain("comments_create");

    const intro = await call(s.keys.member, "POST", `/spaces/${s.spaces.intros.id}/posts`, { body: doc("I'm Mia, new here") });
    const res = await mcp(s.keys.agent, "tools/call", {
      name: "comments_create",
      arguments: { postId: intro.json.id, body: doc("Welcome Mia! Start with the General space.") },
    });
    expect(res.result.isError).toBeFalsy();
    const created = JSON.parse(res.result.content[0].text);
    expect(created.author.kind).toBe("agent");

    const forbidden = await mcp(s.keys.agent, "tools/call", {
      name: "posts_create",
      arguments: { spaceId: s.spaces.intros.id, body: doc("spam") },
    });
    expect(forbidden.result.isError).toBe(true);
  });

  test("MCP is for admins and agents, not regular members", async () => {
    expect((await mcp(s.keys.member, "tools/list", {})).code).toBe("FORBIDDEN");
    expect((await mcp(s.keys.admin, "tools/list", {})).result.tools.length).toBeGreaterThan(0);
  });
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());
