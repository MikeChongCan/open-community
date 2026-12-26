import { expect, test } from "bun:test";
import { docPictures, fileName, isOwnOrigin, isPictureName, mimeType, ownFilePath, parsePictures, pictureHref } from "./files";

const base = "https://community.example.com";

test("the session cookie goes only to the API's own origin", () => {
  expect(isOwnOrigin(`${base}/files/a.png`, base)).toBe(true);
  expect(isOwnOrigin(`${base}/files/a.png`, `${base}/`)).toBe(true);
  expect(isOwnOrigin("https://community.example.com.evil.test/files/a.png", base)).toBe(false);
  expect(isOwnOrigin("https://community.example.community/x", base)).toBe(false);
  expect(isOwnOrigin("https://community.example.com@evil.test/x", base)).toBe(false);
});

test("an upload is recognised as a path or as an address on the API", () => {
  expect(ownFilePath("/files/abc/report.pdf", base)).toBe("/files/abc/report.pdf");
  expect(ownFilePath(`${base}/files/abc/report.pdf`, base)).toBe("/files/abc/report.pdf");
  expect(ownFilePath("https://elsewhere.test/files/abc/report.pdf", base)).toBeNull();
  expect(ownFilePath("/posts/1", base)).toBeNull();
  expect(ownFilePath("/files/../api/me", base)).toBeNull();
});

test("a downloaded file keeps its name and an extension the system knows", () => {
  expect(fileName("/files/1/2b.pdf", "Week 1 notes")).toBe("Week 1 notes.pdf");
  expect(fileName("/files/1/my%20notes.pdf")).toBe("my notes.pdf");
  expect(fileName("/files/1/x.zip", "../../etc/passwd")).toBe("_.._etc_passwd.zip");
  expect(fileName("/files/1/100%.txt")).toBe("100%.txt");
  expect(mimeType("a.PDF")).toBe("application/pdf");
  expect(mimeType("a.unknown")).toBe("application/octet-stream");
  expect(isPictureName("/files/1/a.jpeg?x=1")).toBe(true);
  expect(isPictureName("/files/1/a.pdf")).toBe(false);
});

test("the picture screen pages through a document's pictures and opens the tapped one", () => {
  const doc = {
    content: [
      { type: "image", attrs: { src: "/files/a.png", alt: "A chart" } },
      { type: "bulletList", content: [{ type: "listItem", content: [{ type: "image", attrs: { src: "/files/b.png" } }] }] },
    ],
  };
  const pictures = docPictures(doc, (s) => (typeof s === "string" ? s : null));
  expect(pictures).toEqual([{ src: "/files/a.png", alt: "A chart" }, { src: "/files/b.png", alt: undefined }]);
  const href = pictureHref(pictures, "/files/b.png");
  expect(href.params.index).toBe("1");
  expect(parsePictures(href.params.pictures).map((p) => p.src)).toEqual(["/files/a.png", "/files/b.png"]);
  expect(parsePictures("{nope")).toEqual([]);
});
