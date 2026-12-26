import { expect, test } from "bun:test";
import { createDraftStore } from "./drafts";
import { introReady, selectBlank, sendIntro } from "./intro";

const en = "Hi everyone, I'm Ana. Lately I've been thinking about…";
const zh = "大家好，我是小安。最近在想 ……";

test("the draft as we wrote it, or a half sentence, is not an introduction", () => {
  for (const draft of [en, zh, "Hola a todos. He estado pensando en…"]) expect(introReady(draft, draft)).toBe(false);
  expect(introReady("Something else entirely…  ", en)).toBe(false);
  expect(introReady("   ", en)).toBe(false);
  expect(introReady("大家好……请多关照", zh)).toBe(false);
  expect(introReady("Hello there.", "Hello there.")).toBe(false);
});

test("their own finished sentence can be posted", () => {
  expect(introReady("Hi everyone, I'm Ana. Lately I've been thinking about gardens.", en)).toBe(true);
  expect(introReady("大家好，我是小安。最近在想种菜。", zh)).toBe(true);
});

test("focusing selects the blank, with a space where words need one", () => {
  const picked = selectBlank(en)!;
  expect(picked.text.slice(picked.start, picked.end)).toBe("…");
  expect(picked.text.slice(0, picked.start)).toEndWith("about ");
  const chinese = selectBlank(zh)!;
  expect(chinese.text).toBe(zh);
  expect(chinese.text.slice(chinese.start, chinese.end)).toBe("……");
  expect(selectBlank("All done.")).toBeNull();
});

test("the introduction keeps its keys across edits and restarts, an old stored draft included", async () => {
  const disk = { text: JSON.stringify({ user: "ana", actors: { "ana-in-a": { intro: { text: "A", attempt: { key: "old", content: JSON.stringify({ body: "A" }) } } } } }) };
  let n = 0;
  const open = () => {
    const store = createDraftStore({ read: () => disk.text, write: (text) => void (disk.text = text) });
    store.open("ana", "ana-in-a");
    return store;
  };
  const keys: string[] = [];
  const send = async (body: string, answer: () => Promise<unknown> = () => Promise.reject(new Error("no answer"))) => {
    await sendIntro(open(), body, { body }, () => `k${++n}`, (post) => (keys.push(post.clientKey), answer())).catch(() => {});
    return keys.at(-1);
  };
  expect(await send("B")).toBe("k1");
  expect(await send("A")).toBe("old");
  expect(await send("B", () => Promise.reject(Object.assign(new Error("deleted"), { data: { reason: "POST_ALREADY_SENT_DELETED" } })))).toBe("k1");
  expect(await send("A")).toBe("old");
  expect(await send("B")).toBe("k2");
  await send("B", () => Promise.resolve());
  expect(open().get("intro")).toBeUndefined();
  expect(await send("A")).toBe("k3");
});
