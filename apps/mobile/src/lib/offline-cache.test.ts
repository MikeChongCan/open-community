import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { CACHE_VERSION, MAX_AGE, parseCache, restoreCache, serializeCache, shouldPersist, stateToOnline, throttled, trimPages } from "./offline-cache";

const ok = (root: string, data: unknown, key: unknown[] = [[root, "list"], { type: "query" }]) => {
  const client = new QueryClient();
  client.setQueryData(key, data);
  return client;
};
const fill = (client: QueryClient, root: string, data: unknown) => client.setQueryData([[root, "list"], { type: "query" }], data);

test("only member-facing successful queries are persisted", () => {
  const client = new QueryClient();
  fill(client, "feed", [1]);
  fill(client, "invites", [{ token: "secret" }]);
  fill(client, "notifications", [2]);
  const text = serializeCache(client)!;
  expect(text).toContain("feed");
  expect(text).toContain("notifications");
  expect(text).not.toContain("secret");
  expect(shouldPersist({ queryKey: [["feed", "list"]], state: { status: "pending" } as never })).toBe(false);
  expect(shouldPersist({ queryKey: [["admin", "x"]], state: { status: "success" } as never })).toBe(false);
  expect(shouldPersist({ queryKey: ["weird"], state: { status: "success" } as never })).toBe(false);
});

test("nothing to keep serializes to null", () => {
  expect(serializeCache(new QueryClient())).toBeNull();
  expect(serializeCache(ok("invites", [1]))).toBeNull();
});

test("round trip restores data and keeps dates as dates", () => {
  const when = new Date("2026-01-02T03:04:05.000Z");
  const text = serializeCache(ok("feed", { items: [{ id: "a", createdAt: when }] }))!;
  const next = new QueryClient();
  expect(restoreCache(next, text)).toBe(true);
  const data = next.getQueryData<{ items: { createdAt: Date }[] }>([["feed", "list"], { type: "query" }]);
  expect(data!.items[0]!.createdAt).toBeInstanceOf(Date);
  expect(data!.items[0]!.createdAt.getTime()).toBe(when.getTime());
});

test("infinite lists keep only their first page", () => {
  expect(trimPages({ pages: [[1], [2], [3]], pageParams: [null, "b", "c"] })).toEqual({ pages: [[1]], pageParams: [null] });
  expect(trimPages([1, 2])).toEqual([1, 2]);
  expect(trimPages(null)).toBeNull();
});

test("a restored infinite list refetches its first page without a cursor", () => {
  const text = serializeCache(ok("chat", { pages: [{ items: [] }], pageParams: [undefined] }))!;
  const next = new QueryClient();
  restoreCache(next, text);
  const data = next.getQueryData<{ pageParams: unknown[] }>([["chat", "list"], { type: "query" }]);
  expect(data!.pageParams[0]).toBeUndefined();
});

test("damaged, old, future or other-version files are ignored", () => {
  const text = serializeCache(ok("feed", [1]), 1_000_000)!;
  expect(parseCache(text, 1_000_000 + 1000)).not.toBeNull();
  expect(parseCache(text, 1_000_000 + MAX_AGE + 1)).toBeNull();
  expect(parseCache(text, 1_000_000 - 120_000)).toBeNull();
  expect(parseCache(text.replace(`"version":${CACHE_VERSION}`, '"version":999'), 1_000_001)).toBeNull();
  // What the previous app version saved can name an author the server hides today.
  expect(parseCache(text.replace(`"version":${CACHE_VERSION}`, '"version":1'), 1_000_001)).toBeNull();
  expect(parseCache("{oops")).toBeNull();
  expect(parseCache(null)).toBeNull();
  expect(parseCache('{"version":1,"savedAt":1,"state":{}}', 2)).toBeNull();
});

test("only a missing connection counts as offline", () => {
  expect(stateToOnline({ isConnected: false })).toBe(false);
  expect(stateToOnline({ isConnected: true })).toBe(true);
  expect(stateToOnline({})).toBe(true);
});

test("a page whose last refetch failed is still saved, one that is gone is not", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = [["feed", "list"], { type: "query" }];
  const failWith = (error: Error) => client.fetchQuery({ queryKey: key, queryFn: () => Promise.reject(error), staleTime: 0 }).catch(() => {});
  client.setQueryData(key, ["saved"]);
  await failWith(new TypeError("Network request failed"));
  expect(client.getQueryState(key)!.status).toBe("error");
  const next = new QueryClient();
  restoreCache(next, serializeCache(client));
  expect(next.getQueryState(key)).toMatchObject({ status: "success", data: ["saved"], error: null });

  await failWith(Object.assign(new Error("Forbidden"), { code: "FORBIDDEN" }));
  expect(serializeCache(client)).toBeNull();
});

test("changes that never pause are still saved", async () => {
  let saves = 0;
  const saving = throttled(() => (saves += 1), 20);
  for (let i = 0; i < 12; i++) {
    saving.schedule();
    await new Promise((r) => setTimeout(r, 5));
  }
  expect(saves).toBeGreaterThanOrEqual(2);
  saving.flush();
  const after = saves;
  await new Promise((r) => setTimeout(r, 30));
  expect(saves).toBe(after);
});

test("posts saved before lists carried a discussion still open, and a saved reply keeps its date", () => {
  const data = (items: unknown[]) => ({ pages: [{ items }], pageParams: [undefined] });
  const at = new Date("2026-12-01T10:00:00.000Z");
  const restored = (items: unknown[]) => {
    const next = new QueryClient();
    expect(restoreCache(next, serializeCache(ok("feed", data(items))))).toBe(true);
    return next.getQueryData<{ pages: { items: { discussion?: { lastReply: { createdAt: Date } } }[] }[] }>([["feed", "list"], { type: "query" }])!.pages[0]!.items;
  };
  expect(restored([{ id: "old" }])[0]!.discussion).toBeUndefined();
  expect(restored([{ id: "new", discussion: { people: [], lastReply: { createdAt: at } } }])[0]!.discussion!.lastReply.createdAt).toEqual(at);
});
