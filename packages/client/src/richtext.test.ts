import { expect, test } from "bun:test";
import { docToText, isEmptyDoc, postExcerpt } from "./richtext";

test("link card title and description appear in plain text and make the document nonempty", () => {
  const doc = {
    type: "doc",
    content: [
      {
        type: "linkCard",
        attrs: { url: "/posts/post-1", title: "Sample resource", description: "Preview details", siteName: "Example" },
      },
    ],
  };
  expect(docToText(doc)).toBe("Sample resource\nPreview details");
  expect(isEmptyDoc(doc)).toBe(false);
  expect(docToText({ content: [{ type: "linkCard", attrs: { url: "/posts/post-1" } }] })).toBe("/posts/post-1");
});

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

test("an excerpt is the post's prose: no heading glued into a sentence, no marker for a picture or file", () => {
  const doc = {
    content: [
      paragraph("We changed two things."),
      { type: "heading", content: [{ type: "text", text: "Where the time went" }] },
      { type: "image", attrs: { src: "/files/a.png" } },
      { type: "file", attrs: { url: "/files/a.pdf", name: "a.pdf" } },
      { type: "linkCard", attrs: { url: "/x", title: "A link" } },
      { type: "codeBlock", content: [{ type: "text", text: "rm -rf" }] },
      { type: "bulletList", content: [{ type: "listItem", content: [paragraph("Sales")] }, { type: "listItem", content: [paragraph("Delivery")] }] },
      { type: "blockquote", content: [paragraph("Send it.")] },
    ],
  };
  expect(postExcerpt(doc)).toEqual({ text: "We changed two things. Sales Delivery Send it.", cut: false });
  expect(postExcerpt({ content: [{ type: "image", attrs: { src: "/files/a.png" } }] })).toEqual({ text: "", cut: false });
});

test("a long excerpt stops at a word, and text without spaces at the limit", () => {
  const long = postExcerpt({ content: [paragraph("word ".repeat(100))] });
  expect(long.cut).toBe(true);
  const words = long.text;
  expect(words.endsWith("word…")).toBe(true);
  expect(words.length).toBeLessThanOrEqual(281);
  const chinese = postExcerpt({ content: [paragraph("提案".repeat(200))] }).text;
  expect(Array.from(chinese)).toHaveLength(281);
  // The cut lands on the end of a sentence: one ellipsis, not four dots.
  expect(postExcerpt({ content: [paragraph(`${"a".repeat(270)} done. ${"b".repeat(40)}`)] }).text.endsWith("done…")).toBe(true);
  // An emoji at the cut stays whole.
  expect(postExcerpt({ content: [paragraph("👍".repeat(300))] }).text).toBe(`${"👍".repeat(280)}…`);
});
