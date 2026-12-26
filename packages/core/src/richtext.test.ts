import { expect, test } from "bun:test";
import { DomainError } from "./context";
import { groupMentions, mentionedActorIds, slugify, toPlainText, validateRichText } from "./richtext";
import { previewText } from "@terminus/contract/richtext";

const doc = {
  type: "doc" as const,
  content: [
    { type: "heading", content: [{ type: "text", text: "Title" }] },
    { type: "paragraph", content: [{ type: "text", text: "Hi " }, { type: "mention", attrs: { id: "a1", label: "mia" } }] },
  ],
};

test("toPlainText keeps block breaks and renders mentions", () => {
  expect(toPlainText(doc)).toBe("Title\nHi @mia");
});

test("mentionedActorIds", () => {
  expect(mentionedActorIds(doc)).toEqual(["a1"]);
});

test("slugify keeps CJK characters", () => {
  expect(slugify("你好, World!")).toBe("你好-world");
  expect(slugify("!!!")).toBe("post");
});

test("groupMentions finds @everyone, @all and @space as nodes or text, not inside words or emails", () => {
  const p = (...content: unknown[]) => ({ type: "doc" as const, content: [{ type: "paragraph", content }] });
  expect(groupMentions(p({ type: "text", text: "Hi @everyone!" }))).toEqual(["everyone"]);
  expect(groupMentions(p({ type: "mention", attrs: { id: "space", label: "space" } }))).toEqual(["space"]);
  expect(groupMentions(p({ type: "text", text: "@all 你好" }))).toEqual(["all"]);
  expect(groupMentions(p({ type: "text", text: "mail me at x@all.com or @allison" }))).toEqual([]);
  expect(mentionedActorIds(p({ type: "mention", attrs: { id: "everyone", label: "everyone" } }))).toEqual([]);
});

// What the TipTap editor's getJSON() produces: defaults included (null attributes, link target and rel, the mention's
// suggestion character), nested lists, hard breaks, an image and an embed.
const MIA = "0190a3a0-0000-7000-8000-000000000001";
const LEO = "0190a3a0-0000-7000-8000-000000000002";
const editorDoc = {
  type: "doc" as const,
  content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "周会纪要" }] },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "感谢 " },
        { type: "mention", attrs: { id: MIA, label: "mia", mentionSuggestionChar: "@" } },
        { type: "text", text: " 和 " },
        { type: "mention", attrs: { id: LEO, label: "知了", mentionSuggestionChar: "@" } },
        { type: "hardBreak" },
        { type: "text", marks: [{ type: "link", attrs: { href: "https://example.com/a", target: "_blank", rel: "noopener noreferrer nofollow", class: null, title: null } }, { type: "bold" }], text: "资料" },
      ],
    },
    {
      type: "bulletList",
      content: [
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "一" }] }, { type: "orderedList", attrs: { start: 1, type: null }, content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "mention", attrs: { id: MIA, label: "mia", mentionSuggestionChar: "@" } }] }] }] }] },
      ],
    },
    { type: "image", attrs: { src: "https://cdn.example.com/files/a.png", alt: "a.png", title: null, width: null, height: null } },
    { type: "embed", attrs: { url: "https://youtu.be/dQw4w9WgXcQ" } },
    { type: "codeBlock", attrs: { language: null }, content: [{ type: "text", text: "let a = 1" }] },
    { type: "paragraph" },
  ],
};

test("mentions are found in editor documents, nested in lists, once each", () => {
  expect(mentionedActorIds(editorDoc)).toEqual([MIA, LEO]);
  expect(mentionedActorIds(validateRichText(editorDoc))).toEqual([MIA, LEO]);
});

test("validateRichText keeps editor documents and leaves out attributes nobody reads", () => {
  const out = validateRichText(editorDoc as { type: "doc"; content?: unknown[] });
  const para = out.content![1] as { content: { type: string; attrs?: object; marks?: unknown[] }[] };
  expect(para.content[1]!.attrs).toEqual({ id: MIA, label: "mia" });
  expect(para.content[5]!.marks).toEqual([{ type: "link", attrs: { href: "https://example.com/a" } }, { type: "bold" }]);
  expect(out.content![3]).toEqual({ type: "image", attrs: { src: "https://cdn.example.com/files/a.png", alt: "a.png" } });
  expect(out.content![6]).toEqual({ type: "paragraph" });
  expect(toPlainText(out)).toContain("@mia");
  // Documents written before the editor (plain text, typed mentions, uploaded files) still pass.
  const plain = { type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }, { type: "paragraph", content: [] }, { type: "file", attrs: { url: "https://x.test/f.pdf", name: "f.pdf", size: 3, contentType: "application/pdf" } }] };
  expect(validateRichText(plain)).toEqual(plain);
});

test("link cards are validated and their title and description feed plain text", () => {
  const card = {
    type: "doc" as const,
    content: [
      {
        type: "linkCard",
        attrs: {
          url: "/posts/0190a3a0-0000-7000-8000-000000000003",
          title: "Sample resource",
          description: "Rich preview details",
          image: "https://cdn.example.com/preview.png",
          siteName: "Example",
        },
      },
    ],
  };
  const out = validateRichText(card);
  expect(out).toEqual(card);
  expect(toPlainText(out)).toBe("Sample resource\nRich preview details");
});

test("validateRichText refuses unknown nodes, marks and attributes, unsafe URLs, foreign embeds and oversized documents", () => {
  const reason = (doc: unknown) => {
    try {
      validateRichText(doc as never);
      return null;
    } catch (e) {
      expect(e).toBeInstanceOf(DomainError);
      return (e as DomainError).reason;
    }
  };
  const p = (...content: unknown[]) => ({ type: "doc", content: [{ type: "paragraph", content }] });
  const link = (href: string) => p({ type: "text", text: "x", marks: [{ type: "link", attrs: { href } }] });
  expect(reason({ type: "paragraph" })).toBe("RICH_TEXT_INVALID");
  expect(reason({ type: "doc", content: [{ type: "script", content: [] }] })).toBe("RICH_TEXT_INVALID");
  expect(reason({ type: "doc", content: [{ type: "html", attrs: { html: "<img onerror=alert(1)>" } }] })).toBe("RICH_TEXT_INVALID");
  expect(reason(p({ type: "text", text: "x", marks: [{ type: "highlight" }] }))).toBe("RICH_TEXT_INVALID");
  expect(reason({ type: "doc", content: [{ type: "paragraph", attrs: { style: "color:red" } }] })).toBe("RICH_TEXT_INVALID");
  expect(reason({ type: "doc", content: [{ type: "paragraph", onclick: "x" }] })).toBe("RICH_TEXT_INVALID");
  expect(reason({ type: "doc", content: [{ type: "heading", attrs: { level: 9 } }] })).toBe("RICH_TEXT_INVALID");
  expect(reason(p({ type: "mention", attrs: { id: "not-an-id", label: "x" } }))).toBe("RICH_TEXT_INVALID");
  expect(reason(p({ type: "text", text: "x", content: [] }))).toBe("RICH_TEXT_INVALID");
  expect(reason({ type: "doc", content: [{ type: "doc" }] })).toBe("RICH_TEXT_INVALID");
  expect(reason(link("javascript:alert(1)"))).toBe("RICH_TEXT_UNSAFE_LINK");
  expect(reason(link(" JavaScript:alert(1)"))).toBe("RICH_TEXT_UNSAFE_LINK");
  expect(reason(link("data:text/html,<script>alert(1)</script>"))).toBe("RICH_TEXT_UNSAFE_LINK");
  expect(reason(link("/posts/0190a3a0-0000-7000-8000-000000000003"))).toBeNull();
  expect(reason(link("//evil.example/posts/1"))).toBe("RICH_TEXT_UNSAFE_LINK");
  expect(reason(link("/\\evil.example/posts/1"))).toBe("RICH_TEXT_UNSAFE_LINK");
  expect(reason(link("/posts/1\nnext"))).toBe("RICH_TEXT_UNSAFE_LINK");
  expect(reason({ type: "doc", content: [{ type: "linkCard", attrs: { title: "Missing URL" } }] })).toBe("RICH_TEXT_INVALID");
  expect(reason({ type: "doc", content: [{ type: "linkCard", attrs: { url: "/posts/1", image: "javascript:alert(1)" } }] })).toBe("RICH_TEXT_UNSAFE_LINK");
  expect(reason({ type: "doc", content: [{ type: "linkCard", attrs: { url: "/posts/1", description: "x".repeat(501) } }] })).toBe("RICH_TEXT_INVALID");
  expect(reason(link("mailto:hi@example.com"))).toBeNull();
  expect(reason({ type: "doc", content: [{ type: "image", attrs: { src: "javascript:alert(1)" } }] })).toBe("RICH_TEXT_UNSAFE_LINK");
  expect(reason({ type: "doc", content: [{ type: "image", attrs: { src: "mailto:x@y.z" } }] })).toBe("RICH_TEXT_UNSAFE_LINK");
  expect(reason({ type: "doc", content: [{ type: "embed", attrs: { url: "https://evil.example/player" } }] })).toBe("RICH_TEXT_EMBED_NOT_ALLOWED");
  expect(reason({ type: "doc", content: [{ type: "embed", attrs: { url: "https://www.bilibili.com/video/BV1xx411c7mD" } }] })).toBeNull();
  expect(reason({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "x".repeat(250_000) }] }] })).toBe("RICH_TEXT_TOO_LARGE");
  let deep: unknown = { type: "paragraph" };
  for (let i = 0; i < 30; i++) deep = { type: "blockquote", content: [deep] };
  expect(reason({ type: "doc", content: [deep] })).toBe("RICH_TEXT_INVALID");
});

test("previews and titles leave out the image marker that keeps an image-only post non-empty", () => {
  const image = { type: "image", attrs: { src: "/files/a.png" } };
  const words = { type: "paragraph", content: [{ type: "text", text: "Photos from Friday" }] };
  const only = toPlainText({ type: "doc", content: [image] });
  expect(only).toBe("[Image]");
  expect(previewText(only)).toBe("");
  expect(previewText(toPlainText({ type: "doc", content: [image, words, image] }))).toBe("Photos from Friday");
});

test("previews leave out what is stored for attachments", () => {
  const body = toPlainText({
    type: "doc",
    content: [
      { type: "file", attrs: { src: "/files/a/plan.pdf", name: "plan.pdf" } },
      { type: "embed", attrs: { url: "https://youtu.be/abcdef123" } },
      { type: "paragraph", content: [{ type: "text", text: "See you there" }] },
    ],
  });
  expect(previewText(body)).toBe("plan.pdf\nSee you there");
  expect(previewText("[Video] https://youtu.be/abcdef123")).toBe("");
});
