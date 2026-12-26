import { afterEach, beforeEach, expect, test } from "bun:test";
import { i18n } from "@lingui/core";
import { addMonths, CALENDAR_WEEKDAYS, calendarDays, calendarRange, dayOf, dayStart, eventsByDay, formatDay, isMultiDay, mondayIndex, monthTitle } from "./calendar";
import { setSavedTimeZone } from "./time-zone";

beforeEach(() => i18n.loadAndActivate({ locale: "en", messages: {} }));
afterEach(() => setSavedTimeZone(null));

const event = (id: string, startsAt: string, endsAt = startsAt) => ({ id, startsAt: new Date(startsAt), endsAt: new Date(endsAt) });

test("a month grid is six weeks from the Monday on or before the 1st", () => {
  // December 2026 starts on a Tuesday.
  expect(calendarRange("2026-12-15", "month")).toEqual({ start: "2026-11-30", end: "2027-01-11", days: 42 });
  // A month starting on Monday starts on its 1st; one starting on Sunday shows six days before.
  expect(calendarRange("2026-06-20", "month").start).toBe("2026-06-01");
  expect(calendarRange("2026-11-03", "month").start).toBe("2026-10-26");
  const days = calendarDays("2026-11-30", 42);
  expect(days).toHaveLength(42);
  expect(days.at(-1)).toBe("2027-01-10");
  expect(mondayIndex(days[0]!)).toBe(0);
  expect(calendarRange("2026-12-03", "week")).toEqual({ start: "2026-11-30", end: "2026-12-07", days: 7 });
});

test("events land on every day they cover, inside the range only", () => {
  setSavedTimeZone("Asia/Taipei"); // UTC+8, no clock changes
  const { start, end } = calendarRange("2026-12-01", "month");
  const talk = event("talk", "2026-12-03T12:00:00Z", "2026-12-03T13:00:00Z");
  const retreat = event("retreat", "2026-12-30T01:00:00Z", "2027-01-13T04:00:00Z");
  const untilMidnight = event("late", "2026-12-05T14:00:00Z", "2026-12-05T16:00:00Z");
  const instant = event("instant", "2026-12-08T01:00:00Z");
  const before = event("before", "2026-11-01T01:00:00Z", "2026-11-01T02:00:00Z");
  const atMidnight = event("midnight", "2026-12-08T16:00:00Z");
  const byDay = eventsByDay([talk, retreat, untilMidnight, instant, before, atMidnight], start, end);
  const ids = (day: string) => (byDay.get(day) ?? []).map((e) => e.id);
  expect(ids("2026-12-03")).toEqual(["talk"]);
  expect(ids("2026-12-30")).toEqual(["retreat"]);
  expect(ids("2027-01-10")).toEqual(["retreat"]);
  // The grid ends on 10 January, so the retreat's later days are not listed.
  expect(byDay.has("2027-01-11")).toBe(false);
  expect(ids("2026-12-05")).toEqual(["late"]);
  expect(ids("2026-12-06")).toEqual([]);
  expect(ids("2026-12-08")).toEqual(["instant"]);
  expect(ids("2026-12-09")).toEqual(["midnight"]);
  expect([...byDay.values()].flat().some((e) => e.id === "before")).toBe(false);
  expect(isMultiDay(retreat)).toBe(true);
  expect(isMultiDay(talk)).toBe(false);
  expect(isMultiDay(untilMidnight)).toBe(false);
  expect(isMultiDay(instant)).toBe(false);
});

test("the same event lands on the day the viewer's zone says, either side of midnight", () => {
  const late = event("late", "2026-12-24T23:30:00Z", "2026-12-25T00:30:00Z");
  const days = () => [...eventsByDay([late], "2026-12-01", "2027-01-01").keys()];
  setSavedTimeZone("America/Denver"); // 16:30–17:30 on the 24th
  expect(days()).toEqual(["2026-12-24"]);
  setSavedTimeZone("Europe/London"); // 23:30 on the 24th to 00:30 on the 25th
  expect(days()).toEqual(["2026-12-24", "2026-12-25"]);
  expect(isMultiDay(late)).toBe(true);
  setSavedTimeZone("Asia/Tokyo"); // 08:30–09:30 on the 25th
  expect(days()).toEqual(["2026-12-25"]);
});

test("days start at their zone's midnight through a clock change", () => {
  // New York springs forward on 8 March 2026: that day is 23 hours long.
  expect(dayStart("2026-03-08", "America/New_York").toISOString()).toBe("2026-03-08T05:00:00.000Z");
  expect(dayStart("2026-03-09", "America/New_York").toISOString()).toBe("2026-03-09T04:00:00.000Z");
  // Cuba springs forward at midnight itself: the day starts when the clock reads 01:00.
  expect(dayStart("2026-03-08", "America/Havana").toISOString()).toBe("2026-03-08T05:00:00.000Z");
  expect(dayOf(dayStart("2026-03-08", "America/Havana"), "America/Havana")).toBe("2026-03-08");
  // 23:30 the evening before and the evening of the change are different days, one hour of offset apart.
  setSavedTimeZone("America/New_York");
  const eve = event("eve", "2026-03-08T04:30:00Z");
  const night = event("night", "2026-03-09T03:30:00Z");
  const byDay = eventsByDay([eve, night], "2026-03-01", "2026-04-01");
  expect([...byDay].map(([day, events]) => [day, events.map((e) => e.id)])).toEqual([
    ["2026-03-07", ["eve"]],
    ["2026-03-08", ["night"]],
  ]);
  // An event spanning the short day is listed on each day once.
  const weekend = event("weekend", "2026-03-07T17:00:00Z", "2026-03-09T16:00:00Z");
  expect([...eventsByDay([weekend], "2026-03-01", "2026-04-01").keys()]).toEqual(["2026-03-07", "2026-03-08", "2026-03-09"]);
});

test("paging months keeps the day where it can and clamps it at month end", () => {
  expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
  expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
  expect(addMonths("2026-03-31", -1)).toBe("2026-02-28");
  // A calendar date reads the same wherever the viewer is.
  for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
    setSavedTimeZone(zone);
    expect(monthTitle("2026-12-01")).toBe("December 2026");
    expect(formatDay("2026-12-05")).toBe("December 5, 2026");
    expect([...CALENDAR_WEEKDAYS]).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
  }
  i18n.loadAndActivate({ locale: "zh-CN", messages: {} });
  expect(monthTitle("2026-12-01")).toBe("2026年12月");
  expect(CALENDAR_WEEKDAYS[0]).toBe("周一");
  expect(CALENDAR_WEEKDAYS.map((d) => d)).toHaveLength(7);
});
