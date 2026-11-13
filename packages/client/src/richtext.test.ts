import { expect, test } from "bun:test";
import { docToText, isEmptyDoc } from "./richtext";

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
