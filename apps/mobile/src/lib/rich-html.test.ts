import { expect, test } from "bun:test";
import { validateRichText } from "../../../../packages/core/src/richtext";
import { BLOCK_INDICATOR, caretOnEmptyLine, decodeEntities, endListAtEnd, docHasContent, docImageSources, docToEditor, editorToDoc, parseHtml, type ChipLabels, type EditorImages } from "./rich-html";

type N = Record<string, unknown>;
const doc = (...content: N[]) => ({ type: "doc" as const, content });
const p = (...content: N[]) => (content.length ? { type: "paragraph", content } : { type: "paragraph" });
const t = (text: string, ...marks: string[]) => ({ type: "text", text, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) });
const link = (text: string, href: string, ...more: string[]) => ({ type: "text", text, marks: [{ type: "link", attrs: { href } }, ...more.map((type) => ({ type }))] });
const h = (level: number, ...content: N[]) => ({ type: "heading", attrs: { level }, content });
const ul = (...items: N[][]) => ({ type: "bulletList", content: items.map((c) => ({ type: "listItem", content: [p(...c)] })) });
const ol = (...items: N[][]) => ({ type: "orderedList", attrs: { start: 1 }, content: items.map((c) => ({ type: "listItem", content: [p(...c)] })) });
const quote = (...paras: N[]) => ({ type: "blockquote", content: paras });
const MIA = "0190f3a0-1111-7000-8000-000000000001";
const mention = (label = "mia", id = MIA) => ({ type: "mention", attrs: { id, label } });
const IMG = "/files/abc/photo.jpg";
const image = { type: "image", attrs: { src: IMG, alt: "photo.jpg" } };
const photos: EditorImages = { [IMG]: { uri: "file:///cache/editor/abc.jpg", width: 343, height: 257 } };
const labels: ChipLabels = { linkCard: "Link", file: "Attachment", other: "Content" };

/** doc → editor HTML → doc (nothing edited) gives the same document back, and it passes the API's checks. */
function trips(d: ReturnType<typeof doc>, withPhotos = photos) {
  const e = docToEditor(d, withPhotos, labels);
  const back = editorToDoc(e.html, e);
  expect(back).toEqual(d as never);
  expect(validateRichText(back as never)).toEqual(back as never);
  return e;
}

/** The editor's HTML read without any memo: what a freshly written (or edited) block becomes. */
const fresh = (html: string, e?: ReturnType<typeof docToEditor>) => editorToDoc(html, { blocks: e?.blocks ?? {}, images: e?.images ?? {}, memo: [] }).content;

test("plain paragraphs, empty lines, line breaks and escaping", () => {
  const e = trips(doc(p(t("你好 <b>&amp; 世界")), p(), p(t("a"), { type: "hardBreak" }, t("b"))));
  expect(e.html).toBe("<html><p>你好 &lt;b&gt;&amp;amp; 世界</p>\n<br>\n<p>a</p>\n<p>b</p></html>");
});

test("headings, marks, links, lists and quotes load as editor HTML", () => {
  const d = doc(
    h(1, t("大标题")),
    h(3, t("小", "bold")),
    p(t("粗", "bold"), t("斜", "italic"), t("删", "strike"), t("码", "code"), link("链接", "https://example.com/a?b=1&c=2", "bold")),
    ul([t("一")], [t("二", "italic")]),
    ol([t("first")], [mention()]),
    quote(p(t("引用一")), p(), p(t("引用二"))),
  );
  const e = trips(d);
  expect(e.html).toBe(
    [
      "<html><h1>大标题</h1>",
      "<h3><b>小</b></h3>",
      '<p><b>粗</b><i>斜</i><s>删</s><code>码</code><a href="https://example.com/a?b=1&amp;c=2"><b>链接</b></a></p>',
      "<ul><li>一</li><li><i>二</i></li></ul>",
      `<ol><li>first</li><li><mention text="@mia" indicator="@" id="${MIA}">@mia</mention></li></ol>`,
      "<blockquote><p>引用一</p><br><p>引用二</p></blockquote></html>",
    ].join("\n"),
  );
});

test("mentions are native mention spans and come back as mention nodes", () => {
  const e = trips(doc(p(t("你好 "), mention(), t(" 和 "), mention("Bob 2", "everyone"))));
  expect(e.html).toContain('<mention text="@mia" indicator="@" id="' + MIA + '">@mia</mention>');
  // A mention picked in the editor (setMention("@", "@handle", { id })) as the native side writes it.
  expect(fresh(`<html>\n<p>hi <mention text="@zoe" indicator="@" id="${MIA}">@zoe</mention> </p>\n</html>`)).toEqual([p(t("hi "), mention("zoe"), t(" ")) as never]);
});

test("photos are inline images with their local copy, and keep their attributes", () => {
  const e = trips(doc(p(t("前")), image, p(t("后"))));
  expect(e.html).toBe('<html><p>前</p>\n<p><img src="file:///cache/editor/abc.jpg" width="343" height="257"/></p>\n<p>后</p></html>');
  // An image the old phone editor wrote inside its own paragraph stays that way.
  trips(doc(p(image)));
});

test("a photo inserted in the middle of a line splits it into text, image, text", () => {
  const e = docToEditor(doc(image), photos);
  const html = '<html>\n<p>abc<img src="file:///cache/editor/abc.jpg" width="343" height="257"/>def</p>\n</html>';
  expect(editorToDoc(html, e).content).toEqual([p(t("abc")), image, p(t("def"))] as never);
});

test("an image without a local copy, and everything the editor cannot show, stays whole as a chip", () => {
  const file = { type: "file", attrs: { url: "/files/x/report.pdf", name: "report.pdf", size: 1200, contentType: "application/pdf" } };
  const embed = { type: "embed", attrs: { url: "https://www.youtube.com/watch?v=abcdefghijk" } };
  const card = { type: "linkCard", attrs: { url: "https://example.com/", title: 'A "quoted" <title>' } };
  const code = { type: "codeBlock", attrs: { language: "ts" }, content: [{ type: "text", text: "const a = 1;\nconst b = 2;" }] };
  const rule = { type: "horizontalRule" };
  const nested = { type: "bulletList", content: [{ type: "listItem", content: [p(t("a")), ul([t("b")])] }] };
  const headingBreak = h(2, t("a"), { type: "hardBreak" }, t("b"));
  const d = doc(image, file, embed, card, code, rule, nested, headingBreak);
  const e = trips(d, {});
  expect(Object.keys(e.blocks)).toHaveLength(8);
  expect(e.html).toContain(`indicator="${BLOCK_INDICATOR}" block="2"`);
  expect(e.html).toContain('text="🔗 Link A  quoted   title"');
  expect(e.html).toContain('text="📎 Attachment report.pdf"');
  // Chip labels go into attributes the native side does not escape: no markup characters in them.
  for (const m of e.html.matchAll(/<mention text="([^"]*)" indicator="¶"/g)) expect(m[1]).not.toMatch(/[<>&"]/);
  expect([...e.html.matchAll(/indicator="¶"/g)]).toHaveLength(8);
  // Deleting a chip in the editor deletes that node; the rest stays.
  const without = e.html.replace(/<p><mention[^>]*block="2"[^>]*>.*?<\/mention><\/p>\n?/, "");
  expect(editorToDoc(without, e).content).toEqual([image, embed, card, code, rule, nested, headingBreak] as never);
});

test("unchanged blocks come back exactly, edited ones are read from the editor", () => {
  const breaks = p(t("line one"), { type: "hardBreak" }, t("line two"));
  const titled = p({ type: "text", text: "site", marks: [{ type: "link", attrs: { href: "https://a.example/", title: "T" } }] });
  const started = { type: "orderedList", attrs: { start: 5 }, content: [{ type: "listItem", content: [p(t("five"))] }] };
  const d = doc(breaks, titled, started, p(t("edit me")));
  const e = trips(d);
  // The member edits the last paragraph only.
  const edited = e.html.replace("<p>edit me</p>", "<p>edited <b>now</b></p>");
  expect(editorToDoc(edited, e).content).toEqual([breaks, titled, started, p(t("edited "), t("now", "bold"))] as never);
  // Editing the line-break paragraph turns its lines into paragraphs (the editor has no line breaks).
  const split = e.html.replace("<p>line one</p>", "<p>line 1</p>");
  expect(editorToDoc(split, e).content.slice(0, 2)).toEqual([p(t("line 1")), p(t("line two"))] as never);
});

test("the native editor's own HTML (Android entities, nested tag order, checkbox lists, code blocks)", () => {
  const android = [
    "<html>",
    "<h2>&#26631;&#39064;</h2>",
    "<p><i><b>both</b></i> a&nbsp; b <u>under</u> &#128512;</p>",
    '<ul data-type="checkbox">',
    "<li checked>done</li>",
    "</ul>",
    "<codeblock>",
    "<p>x = 1</p>",
    "<br>",
    "<p>y</p>",
    "</codeblock>",
    '<p><a href="javascript:alert(1)">bad</a> <a href="https://ok.example/?a=1&b=2">ok</a></p>',
    "</html>",
  ].join("\n");
  expect(fresh(android)).toEqual([
    h(2, t("标题")),
    p(t("both", "bold", "italic"), t(" a  b under 😀")),
    ul([t("done")]),
    { type: "codeBlock", content: [{ type: "text", text: "x = 1\n\ny" }] },
    p(t("bad "), link("ok", "https://ok.example/?a=1&b=2")),
  ] as never);
});

test("empty lines at the edges are dropped and an empty editor is an empty document", () => {
  expect(editorToDoc("<html>\n<br>\n<p>hi</p>\n<br>\n<br>\n</html>")).toEqual(doc(p(t("hi"))) as never);
  expect(editorToDoc("<html>\n<p></p>\n</html>")).toEqual(doc() as never);
  expect(docHasContent(editorToDoc("<html>\n<br>\n</html>"))).toBe(false);
  expect(docHasContent(doc(image) as never)).toBe(true);
  expect(docHasContent(doc(p(mention())) as never)).toBe(true);
});

test("lists and quotes interrupted by a photo split around it", () => {
  const e = docToEditor(doc(image), photos);
  const img = '<img src="file:///cache/editor/abc.jpg" width="343" height="257"/>';
  expect(fresh(`<html><ol><li>a</li><li>${img}</li><li>b</li></ol></html>`, e)).toEqual([
    ol([t("a")]),
    image,
    ol([t("b")]),
  ] as never);
  expect(fresh(`<html><blockquote><p>a</p><p>${img}</p></blockquote></html>`, e)).toEqual([quote(p(t("a"))), image] as never);
});

test("an empty last list item or quote line is dropped", () => {
  expect(fresh("<html><ul><li>a</li><li></li></ul><blockquote><p>q</p><br></blockquote></html>")).toEqual([ul([t("a")]), quote(p(t("q")))] as never);
  expect(fresh("<html><ul><li>a</li><li> </li></ul></html>")).toEqual([ul([t("a")])] as never);
  // A loaded empty item survives when the list is not edited, whatever the editor writes for it.
  const withEmpty = doc(ul([t("a")], []));
  const e = docToEditor(withEmpty);
  expect(editorToDoc("<html>\n<ul>\n<li>a</li>\n<li> </li>\n</ul>\n</html>", e)).toEqual(withEmpty as never);
});

test("empty list items are dropped wherever they are, and a list of nothing goes", () => {
  expect(fresh("<html><ul><li>a</li><li></li><li>b</li></ul></html>")).toEqual([ul([t("a")], [t("b")])] as never);
  expect(fresh("<html><ol><li>a</li><li> </li></ol><p>after</p></html>")).toEqual([ol([t("a")]), p(t("after"))] as never);
  expect(fresh("<html><p>x</p><ul><li></li></ul></html>")).toEqual([p(t("x"))] as never);
});

test("caretOnEmptyLine finds the empty line the caret is on", () => {
  expect(caretOnEmptyLine("", 0)).toBe(true);
  expect(caretOnEmptyLine("a\n", 2)).toBe(true);
  expect(caretOnEmptyLine("a\n\u200B\nb", 2)).toBe(true);
  expect(caretOnEmptyLine("a\nb", 3)).toBe(false);
  expect(caretOnEmptyLine("a\nb", 1)).toBe(false);
  expect(caretOnEmptyLine("a\n\nb", 2)).toBe(true);
});

test("endListAtEnd turns Return on an empty last item into a line after the list", () => {
  expect(endListAtEnd("<html>\n<ul>\n<li>alpha</li>\n<li></li>\n<li></li>\n</ul>\n</html>")).toBe("<html>\n<ul>\n<li>alpha</li>\n</ul>\n<br>\n</html>");
  expect(endListAtEnd("<html>\n<p>x</p>\n<ol>\n<li>\u200B</li>\n</ol>\n</html>")).toBe("<html>\n<p>x</p>\n<br>\n</html>");
  expect(endListAtEnd("<html>\n<ul>\n<li>alpha</li>\n</ul>\n</html>")).toBeNull();
  expect(endListAtEnd("<html>\n<ul>\n<li></li>\n</ul>\n<p>after</p>\n</html>")).toBeNull();
});

test("helpers: entities, the HTML reader, image sources", () => {
  expect(decodeEntities("&lt;a&gt; &amp;b &#x41;&#66; &unknown; &")).toBe("<a> &b AB &unknown; &");
  const root = parseHtml('<p class="x">a<br>b<img src="u"/>c</p>');
  expect(root.children).toHaveLength(1);
  expect(docImageSources(doc(p(t("x")), image, quote(p(image as never))))).toEqual([IMG]);
});
