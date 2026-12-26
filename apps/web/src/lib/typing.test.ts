import { expect, test } from "bun:test";
import { EMPTY_DOC, textToDoc } from "@terminus/client";
import { shouldSendTyping } from "@/lib/typing";

test("an editor with nothing written is not someone typing", () => {
  expect(shouldSendTyping(EMPTY_DOC, 0, 10_000)).toBe(false);
  expect(shouldSendTyping({ type: "doc", content: [{ type: "paragraph" }] }, 0, 10_000)).toBe(false);
});

test("writing tells the room at most every three seconds", () => {
  expect(shouldSendTyping(textToDoc("hi"), 0, 10_000)).toBe(true);
  expect(shouldSendTyping(textToDoc("hi"), 9_000, 10_000)).toBe(false);
});
