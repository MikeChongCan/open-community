import { expect, test } from "bun:test";
import { emailLanguage } from "./email-language";

test("normalizes recipient languages and legacy values", () => {
  for (const value of ["en", "en-US", "EN-gb", "english"]) expect(emailLanguage(value)).toBe("en");
  for (const value of [null, undefined, "zh-CN", "zh-TW", "ja", "unknown", ""]) expect(emailLanguage(value)).toBe("zh-CN");
});
