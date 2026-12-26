import { expect, test } from "bun:test";
import { introSender, introUnfinished, trailingEllipsis } from "@/lib/welcome";

const en = "Hi everyone, I'm Ana. Lately I've been thinking about…";
const zh = "大家好，我是 Ana。最近我在琢磨……";

test("the draft as written cannot be posted, in any language", () => {
  expect(introUnfinished(en, en)).toBe(true);
  expect(introUnfinished(zh, zh)).toBe(true);
  expect(introUnfinished(`${en}  \n`, en)).toBe(true);
  expect(introUnfinished("", en)).toBe(true);
});

test("a sentence that still trails off cannot be posted", () => {
  expect(introUnfinished("Hi, I'm Ana and…", en)).toBe(true);
  expect(introUnfinished("我是 Ana，最近……", zh)).toBe(true);
});

test("the member's own words can", () => {
  expect(introUnfinished("Hi everyone, I'm Ana. Lately I've been thinking about evals.", en)).toBe(false);
  expect(introUnfinished("Hmm… I run a bakery.", en)).toBe(false);
});

test("the ellipsis to select is the whole of it", () => {
  expect(trailingEllipsis(zh)).toBe("……");
  expect(trailingEllipsis(en)).toBe("…");
  expect(trailingEllipsis("No ellipsis.")).toBeUndefined();
});

test("a refused introduction forgets only its own key: an earlier unanswered one keeps its key", async () => {
  let n = 0;
  const send = introSender(() => `k${++n}`);
  const tried = (body: string, answer: () => Promise<unknown>) => {
    let key = "";
    return send({ body }, (post) => ((key = post.clientKey), answer())).then(() => key, () => key);
  };
  const lost = () => Promise.reject(new Error("offline"));
  const deleted = () => Promise.reject(Object.assign(new Error("deleted"), { data: { reason: "POST_ALREADY_SENT_DELETED" } }));
  expect(await tried("A", lost)).toBe("k1");
  expect(await tried("B", deleted)).toBe("k2");
  expect(await tried("A", lost)).toBe("k1");
  expect(await tried("B", lost)).toBe("k3");
});
