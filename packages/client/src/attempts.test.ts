import { expect, test } from "bun:test";
import { isSentAndDeleted, MAX_ATTEMPTS, withAttempt, type Attempt } from "./attempts";

let n = 0;
const newKey = () => `k${++n}`;
const keyOf = (attempts: Attempt[]) => attempts.at(-1)!.key;

test("the same content keeps its key, changed content gets another, and going back finds the first again", () => {
  const one = withAttempt([], { title: "Hi", body: ["a"] }, newKey);
  const again = withAttempt(one, { title: "Hi", body: ["a"] }, newKey);
  expect(again).toEqual(one);
  const edited = withAttempt(again, { title: "Hi", body: ["a", "b"] }, newKey);
  expect(keyOf(edited)).not.toBe(keyOf(one));
  expect(keyOf(withAttempt(edited, { title: "Hi", body: ["a"] }, newKey))).toBe(keyOf(one));
});

test("only the refusal that says it was sent and deleted asks for a new key", () => {
  expect(isSentAndDeleted(Object.assign(new Error("x"), { data: { reason: "POST_ALREADY_SENT_DELETED" } }))).toBe(true);
  for (const other of [new Error("No network"), Object.assign(new Error("x"), { data: { reason: "POST_EMPTY" } }), null]) expect(isSentAndDeleted(other)).toBe(false);
});

test("the history is bounded: the words sent longest ago are forgotten, and words sent again count as recent", () => {
  let n = 0;
  const key = () => `b${++n}`;
  let attempts: Attempt[] = [];
  const send = (words: string) => (attempts = withAttempt(attempts, words, key));
  for (let i = 0; i < MAX_ATTEMPTS; i++) send(`words ${i}`);
  send("words 0");
  send("one more");
  expect(attempts.length).toBe(MAX_ATTEMPTS);
  expect(keyOf(send("words 0"))).toBe("b1");
  expect(keyOf(send("words 1"))).not.toBe("b2");
});
