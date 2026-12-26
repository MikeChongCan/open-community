import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { indexedDbDevice } from "@/lib/draft-device";

const src = join(import.meta.dir, "..");
const sources = [...new Bun.Glob("**/*.{ts,tsx}").scanSync(src)].filter((file) => !file.includes(".test."));
const using = (pattern: RegExp) => sources.filter((file) => pattern.test(readFileSync(join(src, file), "utf8"))).map((file) => relative(".", file)).sort();

test("the session ends in one place, which also removes the drafts", () => {
  // `authClient` has no `signOut` (a type error to call), and what does is for this one module.
  expect(using(/\bendServerSession\b/)).toEqual(["lib/api.ts", "lib/sign-out.ts"]);
  expect(using(/\bforgetDrafts\(\)/)).toEqual(["lib/post-draft.ts", "lib/sign-out.ts"]);
  expect(using(/createAuthClient\(/)).toEqual(["lib/api.ts"]);
});

test("a device slow to open and then silent is given up on after one wait, not two", async () => {
  // Opens late, and its transaction never answers.
  const request = {} as { result: unknown; onsuccess: () => void };
  const silent = { transaction: () => ({ objectStore: () => ({ getAllKeys: () => ({}), getAll: () => ({}) }) }), close: () => {} };
  const device = indexedDbDevice({
    open: () => {
      setTimeout(() => ((request.result = silent), request.onsuccess()), 1_500);
      return request;
    },
  } as unknown as IDBFactory);
  const started = performance.now();
  await expect(device.run(() => {})).rejects.toThrow("did not answer");
  expect(performance.now() - started).toBeLessThan(2_600);
}, 10_000);
