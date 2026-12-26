import { expect, test } from "bun:test";
import { emailLanguage, viewerLanguage } from "./email-language";

test("normalizes recipient languages and legacy values to the five locales; unknown is English", () => {
  for (const value of ["en", "en-US", "EN-gb", null, undefined, "ja", "unknown", ""]) expect(emailLanguage(value)).toBe("en");
  for (const value of ["zh-CN", "zh", "zh-Hans", "zh_SG"]) expect(emailLanguage(value)).toBe("zh-CN");
  for (const value of ["zh-TW", "zh-Hant", "zh-HK"]) expect(emailLanguage(value)).toBe("zh-TW");
  expect(emailLanguage("es-419")).toBe("es");
  expect(emailLanguage("fr-CA")).toBe("fr");
});

test("API labels follow the requesting app's language first (X-Terminus-Locale), without a database lookup", async () => {
  const db = new Proxy({}, { get: () => { throw new Error("no lookup expected"); } }) as never;
  expect(await viewerLanguage({ db, viewer: { id: "a", communityId: "c" }, locale: "fr" })).toBe("fr");
  expect(await viewerLanguage({ db, viewer: { id: "a", communityId: "c" }, locale: "zh-TW" })).toBe("zh-TW");
});
