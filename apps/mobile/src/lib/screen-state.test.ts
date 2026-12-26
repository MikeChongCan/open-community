import { expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { isGone, LOAD_TIMEOUT_MS, pageError, restartFirstLoads, startDeadline, waiting } from "./screen-state";

test("a screen with no connection says so at once", () => {
  expect(waiting("paused", false)).toBe("offline");
  expect(waiting("fetching", false)).toBe("loading");
});

test("a load that never answers times out to an error, and trying again gets the data", async () => {
  expect(LOAD_TIMEOUT_MS).toBe(10_000);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let calls = 0;
  const observer = new QueryObserver(client, {
    queryKey: ["page"],
    queryFn: ({ signal }) => {
      void signal; // Read it, as the API client does, so a cancel really drops the request.
      calls += 1;
      return calls === 1 ? new Promise<string>(() => {}) : Promise.resolve("page");
    },
  });
  const unsubscribe = observer.subscribe(() => {});
  let expired = false;
  await new Promise<void>((done) => startDeadline(() => ((expired = true), done()), 5));
  expect(waiting(observer.getCurrentResult().fetchStatus, expired)).toBe("slow");

  await restartFirstLoads(client);
  expect(calls).toBe(2);
  expect(observer.getCurrentResult().data).toBe("page");
  unsubscribe();
  client.clear();
});

test("a cancelled deadline never fires", async () => {
  let fired = false;
  startDeadline(() => (fired = true), 1)();
  await new Promise((r) => setTimeout(r, 5));
  expect(fired).toBe(false);
});

test("a failed refetch keeps what is on screen, unless it is gone for this person", () => {
  const offline = new TypeError("Network request failed");
  const gone = Object.assign(new Error("Not found"), { code: "NOT_FOUND" });
  expect(pageError({ data: undefined, error: offline })).toBe(offline);
  expect(pageError({ data: ["saved"], error: offline })).toBeNull();
  expect(pageError({ data: ["saved"], error: gone })).toBe(gone);
  expect(pageError({ data: ["saved"], error: null })).toBeNull();
  expect(pageError({ data: undefined, error: null })).toBeNull();
  expect(isGone(offline)).toBe(false);
});
