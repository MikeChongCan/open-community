import { expect, test } from "bun:test";
import { absoluteSrc, safeHref, safeSrc } from "./richtext";
import { FileUrl } from "./schemas";

test("image and file addresses: http(s), or a single-slash same-origin path with the same guards as links", () => {
  expect(safeSrc("https://cdn.example.com/a.png")).toBe("https://cdn.example.com/a.png");
  expect(safeSrc("/files/private/c1/u1.png")).toBe("/files/private/c1/u1.png");
  expect(safeSrc("/files/public/c1/u1.png?v=2#x")).toBe("/files/public/c1/u1.png?v=2#x");
  for (const bad of ["//evil.example/a.png", "/files\\..\\a.png", "/files/a\n.png", "/files/a\u0000.png", "/files/a\u0085.png", `/files/${"a".repeat(2048)}`, "javascript:alert(1)", "data:image/png;base64,AAAA", "files/a.png", "", 3, null]) {
    expect(safeSrc(bad)).toBeNull();
    if (typeof bad === "string" && bad.startsWith("/")) expect(safeHref(bad)).toBeNull();
  }
});

test("a same-origin path made absolute against the origin that serves it", () => {
  expect(absoluteSrc("/files/public/c1/u1.png", "https://api.example.org")).toBe("https://api.example.org/files/public/c1/u1.png");
  expect(absoluteSrc("/files/public/c1/u1.png", "https://example.org/community/")).toBe("https://example.org/community/files/public/c1/u1.png");
  expect(absoluteSrc("https://cdn.example.com/a.png", "https://api.example.org")).toBe("https://cdn.example.com/a.png");
  expect(absoluteSrc("//evil.example/a.png", "https://api.example.org")).toBeNull();
  expect(absoluteSrc("/files/a.png", "ftp://api.example.org")).toBeNull();
  expect(absoluteSrc("/files/a.png", "https://user:pw@api.example.org")).toBeNull();
  expect(absoluteSrc("/files/a.png", "not a url")).toBeNull();
});

test("avatar, cover and logo inputs take a URL or an uploaded file's /files/ path", () => {
  expect(FileUrl.safeParse("https://cdn.example.com/a.png").success).toBe(true);
  expect(FileUrl.safeParse("/files/public/c1/u1.png").success).toBe(true);
  for (const bad of ["/settings", "//evil.example/files/a.png", "/files/a\n.png", "files/a.png"]) expect(FileUrl.safeParse(bad).success).toBe(false);
});
