import { afterEach, expect, test } from "bun:test";
import { i18n } from "@lingui/core";
import { formatter } from "@lingui/format-po";
import { setSavedTimeZone } from "@terminus/client";
import { LOCALES, type Locale } from "@terminus/i18n";
import { formatShortRelative, joinedMonth } from "./short-relative";

// The app's own catalogs. Metro compiles them; these messages only fill in a number, "{mins}m" -> [["mins"], "m"].
const compiled = (text: string) => text.split(/\{(\w+)\}/).map((part, i) => (i % 2 ? [part] : part)).filter((part) => part !== "");
const catalogs = new Map<Locale, Record<string, (string | string[])[]>>();
for (const locale of LOCALES) {
  const parsed = await formatter().parse(await Bun.file(new URL(`../locales/${locale}.po`, import.meta.url)).text(), { locale, sourceLocale: "en", filename: "" });
  catalogs.set(locale, Object.fromEntries(Object.entries(parsed).map(([id, m]) => [id, compiled(m.translation || id)])));
}
const speak = (locale: Locale) => i18n.loadAndActivate({ locale, messages: catalogs.get(locale)! });
speak("en");

afterEach(() => {
  setSavedTimeZone(null);
  speak("en");
});

const now = new Date("2026-12-10T12:00:00Z");
const ago = (at: string) => formatShortRelative(new Date(at), now);
const all = () => [ago("2026-12-10T11:59:30Z"), ago("2026-12-10T11:47:00Z"), ago("2026-12-10T09:00:00Z"), ago("2026-12-08T10:00:00Z")];

test("formats short relative dates compactly without 'yesterday'", () => {
  expect(all()).toEqual(["now", "13m", "3h", "2d"]);
  expect(ago("2026-12-09T10:00:00Z")).toBe("1d");
  expect(ago("2026-12-04T10:00:00Z")).toBe("6d");
  expect(ago("2026-12-01T10:00:00Z")).toMatch(/Dec 1|1/);
});

test("the short form is in the app's language", () => {
  const said = Object.fromEntries((["zh-CN", "zh-TW", "es", "fr"] as const).map((locale) => (speak(locale), [locale, all()])));
  expect(said).toEqual({
    "zh-CN": ["刚刚", "13分钟", "3小时", "2天"],
    "zh-TW": ["剛剛", "13分鐘", "3小時", "2天"],
    es: ["ahora", "13 min", "3 h", "2 d"],
    fr: ["à l'instant", "13 min", "3 h", "2 j"],
  });
});

test("the month joined and its year are both in the member's zone, not the phone's", () => {
  const newYear = new Date("2025-12-31T18:00:00Z");
  setSavedTimeZone("Asia/Singapore");
  expect(joinedMonth(newYear, now)).toBe("January");
  setSavedTimeZone("America/Denver");
  expect(joinedMonth(newYear, now)).toBe("December 2025");
});
