import { expect, test } from "bun:test";
import { collapseReplies, docMentions, insertMention, isEditableDoc, mentionTokenAt } from "./mention-text";

test("finds the @word at the cursor, not only at the end", () => {
  expect(mentionTokenAt("hi @al", 6)).toEqual({ start: 3, end: 6, query: "al" });
  expect(mentionTokenAt("hi @al there", 6)).toEqual({ start: 3, end: 6, query: "al" });
  expect(mentionTokenAt("hi @alice", 6)).toEqual({ start: 3, end: 9, query: "al" });
  expect(mentionTokenAt("@", 1)).toEqual({ start: 0, end: 1, query: "" });
  expect(mentionTokenAt("第一行\n@小", 6)).toEqual({ start: 4, end: 6, query: "小" });
  expect(mentionTokenAt("（@a", 3)).toEqual({ start: 1, end: 3, query: "a" });
});

test("no token away from an @word, inside an email, or past the text", () => {
  expect(mentionTokenAt("hi @al there", 10)).toBeNull();
  expect(mentionTokenAt("hi @al there", 2)).toBeNull();
  expect(mentionTokenAt("me@example.com", 14)).toBeNull();
  expect(mentionTokenAt("hello", 5)).toBeNull();
  expect(mentionTokenAt("@a @b", 5)).toEqual({ start: 3, end: 5, query: "b" });
  expect(mentionTokenAt("@a", 99)).toEqual({ start: 0, end: 2, query: "a" });
});

test("inserting a mention replaces the word and puts the cursor after it", () => {
  const t = mentionTokenAt("hi @al there", 6)!;
  expect(insertMention("hi @al there", t, "alice")).toEqual({ text: "hi @alice there", cursor: 10 });
  const end = mentionTokenAt("hi @al", 6)!;
  expect(insertMention("hi @al", end, "alice")).toEqual({ text: "hi @alice ", cursor: 10 });
  const mid = mentionTokenAt("hi @alice there", 6)!;
  expect(insertMention("hi @alice there", mid, "bob")).toEqual({ text: "hi @bob there", cursor: 8 });
});

test("reads mentions out of a document and allows editing them", () => {
  const doc = { content: [{ type: "paragraph", content: [{ type: "text", text: "hi " }, { type: "mention", attrs: { id: "u1", label: "alice" } }, { type: "hardBreak" }] }] };
  expect(docMentions(doc)).toEqual([{ id: "u1", label: "alice" }]);
  expect(isEditableDoc(doc)).toBe(true);
  expect(isEditableDoc({ content: [{ type: "paragraph", content: [{ type: "image" }] }] })).toBe(false);
  expect(isEditableDoc({ content: [{ type: "paragraph", content: [{ type: "text", text: "x", marks: [{ type: "bold" }] }] }] })).toBe(false);
});

test("collapses replies beyond two unless opened or one is highlighted", () => {
  const r = ["a", "b", "c", "d", "e"].map((id) => ({ id }));
  expect(collapseReplies(r.slice(0, 2), false)).toEqual({ shown: r.slice(0, 2), hidden: 0 });
  expect(collapseReplies(r, false)).toEqual({ shown: r.slice(0, 2), hidden: 3 });
  expect(collapseReplies(r, true).hidden).toBe(0);
  expect(collapseReplies(r, false, "d").shown).toHaveLength(5);
  expect(collapseReplies(r, false, "a").hidden).toBe(3);
});
