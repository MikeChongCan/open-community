import { expect, test } from "bun:test";
import { expandRecurrence, formatEventTime, renderReminder, toICalendar, zonedToUtc } from "./event-calendar";

const at = (tz: string, year: number, month: number, day: number, hour: number, minute = 0) => zonedToUtc({ year, month, day, hour, minute }, tz);
const local = (d: Date, tz: string) => formatEventTime(d, tz);

test("weekly events keep their local time across a daylight-saving change", () => {
  const tz = "America/New_York";
  const start = at(tz, 2026, 3, 2, 20);
  const occ = expandRecurrence({ startsAt: start, endsAt: new Date(start.getTime() + 3_600_000), timezone: tz, rule: { freq: "weekly", interval: 1, count: 3 } });
  expect(occ.map((o) => local(o.startsAt, tz))).toEqual(["3月2日 周一 20:00", "3月9日 周一 20:00", "3月16日 周一 20:00"]);
  // DST started on 8 March: the UTC time moves, the local one does not.
  expect(occ[0]!.startsAt.toISOString()).toBe("2026-03-03T01:00:00.000Z");
  expect(occ[1]!.startsAt.toISOString()).toBe("2026-03-10T00:00:00.000Z");
  expect(occ.every((o) => o.endsAt.getTime() - o.startsAt.getTime() === 3_600_000)).toBe(true);
});

test("monthly on the 31st skips shorter months; until is inclusive and local", () => {
  const tz = "Asia/Shanghai";
  const start = at(tz, 2026, 1, 31, 9);
  const occ = expandRecurrence({ startsAt: start, endsAt: start, timezone: tz, rule: { freq: "monthly", interval: 1, until: "2026-07-31" } });
  expect(occ.map((o) => local(o.startsAt, tz))).toEqual(["1月31日 周六 09:00", "3月31日 周二 09:00", "5月31日 周日 09:00", "7月31日 周五 09:00"]);
});

test("weekly on chosen weekdays every other week, daily and yearly", () => {
  const tz = "Asia/Shanghai";
  const start = at(tz, 2026, 10, 12, 7); // a Monday
  const biweekly = expandRecurrence({ startsAt: start, endsAt: start, timezone: tz, rule: { freq: "weekly", interval: 2, byWeekday: [0, 3], count: 4 } });
  expect(biweekly.map((o) => local(o.startsAt, tz))).toEqual(["10月12日 周一 07:00", "10月15日 周四 07:00", "10月26日 周一 07:00", "10月29日 周四 07:00"]);
  const daily = expandRecurrence({ startsAt: start, endsAt: start, timezone: tz, rule: { freq: "daily", interval: 3, count: 3 } });
  expect(daily.map((o) => local(o.startsAt, tz))).toEqual(["10月12日 周一 07:00", "10月15日 周四 07:00", "10月18日 周日 07:00"]);
  const leap = at(tz, 2028, 2, 29, 12);
  const yearly = expandRecurrence({ startsAt: leap, endsAt: leap, timezone: tz, rule: { freq: "yearly", interval: 1, until: "2036-12-31" } });
  expect(yearly.map((o) => o.startsAt.getUTCFullYear())).toEqual([2028, 2032, 2036]);
});

test("series are bounded to 100 occurrences", () => {
  const start = at("UTC", 2026, 1, 1, 0);
  expect(expandRecurrence({ startsAt: start, endsAt: start, timezone: "UTC", rule: { freq: "daily", interval: 1, count: 500 } })).toHaveLength(100);
});

test("iCalendar output escapes text and folds long lines", () => {
  const start = new Date("2026-10-17T12:00:00Z");
  const ics = toICalendar(
    [{ id: "e1", title: "读书会, 第 5 章; 长标题".padEnd(60, "长"), description: "第一行\n第二行", startsAt: start, endsAt: new Date(start.getTime() + 5_400_000), location: "Zoom", url: "https://x.test/events/e1", updatedAt: start }],
    { name: "我的活动" },
  );
  expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
  expect(ics).toContain("DTSTART:20261017T120000Z\r\n");
  expect(ics).toContain("DTEND:20261017T133000Z\r\n");
  expect(ics).toContain("SUMMARY:读书会\\, 第 5 章\\; 长标题");
  expect(ics).toContain("DESCRIPTION:第一行\\n第二行");
  const lines = ics.split("\r\n");
  expect(lines.every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
  expect(lines.some((l) => l.startsWith(" "))).toBe(true);
});

test("reminder variables are filled in the recipient's time zone", () => {
  const start = new Date("2026-10-17T12:00:00Z");
  const vars = { name: "周明", title: "读书会", startsAt: start, endsAt: start, location: "线上", link: "https://x.test" };
  expect(renderReminder("{名字}：{活动} {开始时间}（{时区}）", { ...vars, timezone: "Asia/Shanghai" })).toBe("周明：读书会 10月17日 周六 20:00（Asia/Shanghai（GMT+8））");
  expect(renderReminder("{开始时间} {未知}", { ...vars, timezone: "America/Los_Angeles" })).toBe("10月17日 周六 05:00 {未知}");
});
