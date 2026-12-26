import { describe, expect, test } from "bun:test";
import { firstLocale, intlLocale, joinPhrases, joinSentences, matchLocale, negotiateLocale, parseAcceptLanguage } from "../src/index";

describe("matchLocale", () => {
  test("exact tags", () => {
    for (const tag of ["en", "zh-CN", "zh-TW", "es", "fr"]) expect(matchLocale(tag)).toBe(tag as never);
  });
  test("regional and script variants", () => {
    expect(matchLocale("en-GB")).toBe("en");
    expect(matchLocale("es-419")).toBe("es");
    expect(matchLocale("fr_CA")).toBe("fr");
    expect(matchLocale("zh")).toBe("zh-CN");
    expect(matchLocale("zh-Hans")).toBe("zh-CN");
    expect(matchLocale("zh-SG")).toBe("zh-CN");
    expect(matchLocale("zh-Hans-HK")).toBe("zh-CN");
    expect(matchLocale("zh-Hant")).toBe("zh-TW");
    expect(matchLocale("zh-HK")).toBe("zh-TW");
    expect(matchLocale("zh-MO")).toBe("zh-TW");
    expect(matchLocale("zh_tw")).toBe("zh-TW");
    expect(matchLocale("ZH-hant-TW")).toBe("zh-TW");
  });
  test("unsupported or empty", () => {
    expect(matchLocale("de")).toBeNull();
    expect(matchLocale("")).toBeNull();
    expect(matchLocale(null)).toBeNull();
    expect(matchLocale(undefined)).toBeNull();
    expect(matchLocale("  ")).toBeNull();
  });
});

describe("parseAcceptLanguage", () => {
  test("orders by quality, keeps header order on ties, drops q=0 and *", () => {
    expect(parseAcceptLanguage("de;q=0.9, fr-CA;q=0.8, zh-TW, *;q=0.1, en;q=0")).toEqual(["zh-TW", "de", "fr-CA"]);
    expect(parseAcceptLanguage("es, fr")).toEqual(["es", "fr"]);
    expect(parseAcceptLanguage("")).toEqual([]);
    expect(parseAcceptLanguage(null)).toEqual([]);
  });
  test("firstLocale skips unsupported", () => {
    expect(firstLocale(parseAcceptLanguage("de-DE,de;q=0.9,fr;q=0.8"))).toBe("fr");
    expect(firstLocale(["ja", "ko"])).toBeNull();
  });
});

describe("negotiateLocale", () => {
  test("member preference wins over everything", () => {
    expect(negotiateLocale({ member: "fr", query: "es", cookie: "zh-CN", accept: "en", device: ["zh-TW"], community: "en", fallback: "zh-CN" })).toBe("fr");
  });
  test("then ?lang, then cookie", () => {
    expect(negotiateLocale({ member: null, query: "es", cookie: "zh-CN", accept: "en" })).toBe("es");
    expect(negotiateLocale({ query: "xx", cookie: "zh-CN", accept: "en" })).toBe("zh-CN");
    expect(negotiateLocale({ query: "zh", accept: "en" })).toBe("zh-CN");
  });
  test("then Accept-Language / navigator.languages, then device", () => {
    expect(negotiateLocale({ accept: "de, zh-HK;q=0.5", fallback: "en" })).toBe("zh-TW");
    expect(negotiateLocale({ accept: ["ja", "fr-FR"], fallback: "en" })).toBe("fr");
    expect(negotiateLocale({ device: ["de-DE", "es-MX"], fallback: "en" })).toBe("es");
  });
  test("then community default, brand default, English", () => {
    expect(negotiateLocale({ accept: "de", community: "zh-TW", fallback: "fr" })).toBe("zh-TW");
    expect(negotiateLocale({ accept: "de", fallback: "fr" })).toBe("fr");
    expect(negotiateLocale({})).toBe("en");
    expect(negotiateLocale({ fallback: "klingon" })).toBe("en");
  });
});

test("intlLocale uses script tags for Chinese", () => {
  expect(intlLocale("zh-CN")).toBe("zh-Hans-CN");
  expect(intlLocale("zh-TW")).toBe("zh-Hant-TW");
  expect(intlLocale("fr")).toBe("fr");
});

describe("joinSentences", () => {
  test("spaces between sentences except in Chinese", () => {
    expect(joinSentences("en", ["One.", "", "Two."])).toBe("One. Two.");
    expect(joinSentences("fr", ["Un.", false, "Deux."])).toBe("Un. Deux.");
    expect(joinSentences("zh-TW", ["一。", "二。"])).toBe("一。二。");
    expect(joinSentences("xx", ["A.", "B."])).toBe("A. B.");
    expect(joinPhrases("es", ["a", null, "b"])).toBe("a, b");
    expect(joinPhrases("zh-CN", ["甲", "乙"])).toBe("甲，乙");
  });
});
