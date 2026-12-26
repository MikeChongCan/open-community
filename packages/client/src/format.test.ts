import { afterEach, expect, test } from "bun:test";
import { i18n } from "@lingui/core";
import { formatClock, formatClockRange } from "./format";

afterEach(() => i18n.loadAndActivate({ locale: "en", messages: {} }));

const at = (hour: number, minute = 0) => new Date(Date.UTC(2026, 11, 24, hour, minute));

test("a time has no leading zero, and a range says the half of the day once, in every language", () => {
  const shown = Object.fromEntries(
    ["en", "zh-CN", "zh-TW", "es", "fr"].map((locale) => {
      i18n.loadAndActivate({ locale, messages: {} });
      // The space before "PM" is a plain or a narrow one, as the engine's data has it.
      const plain = (text: string) => text.replace(/\s/g, " ");
      return [locale, [formatClock(at(8, 5), "UTC"), formatClockRange(at(20), at(21), "UTC"), formatClockRange(at(11), at(13), "UTC")].map(plain)];
    }),
  );
  expect(shown.en).toEqual(["8:05 AM", "8:00–9:00 PM", "11:00 AM–1:00 PM"]);
  expect(shown["zh-CN"]).toEqual(["8:05", "20:00–21:00", "11:00–13:00"]);
  expect(shown.es).toEqual(["8:05", "20:00–21:00", "11:00–13:00"]);
  expect(shown.fr).toEqual(["8:05", "20:00–21:00", "11:00–13:00"]);
  // Taiwan's half-day word leads, and which word ICU picks differs between engines.
  expect(shown["zh-TW"]![0]).toMatch(/^\D+8:05$/);
  expect(shown["zh-TW"]![1]).toMatch(/^\D+8:00–9:00$/);
  expect(shown["zh-TW"]![2]).toMatch(/^\D+11:00–\D+1:00$/);
});
