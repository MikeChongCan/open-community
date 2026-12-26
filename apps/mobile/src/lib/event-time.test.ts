import { afterEach, describe, expect, test } from "bun:test";
import { setSavedTimeZone } from "@terminus/client";
import { eventDateParts, eventMonthHeading, eventRowTime, eventTimeLines, eventWhen, offsetLabel, timeRange } from "./event-time";

describe("event time", () => {
  afterEach(() => setSavedTimeZone(null));
  /** A signed-in member: their saved zone applies to the app, the community's comes with them. */
  const me = (timezone: string, community: string | null = "Asia/Shanghai") => {
    setSavedTimeZone(timezone);
    return { timezone, community: { timezone: community } } as never;
  };
  const start = new Date("2026-11-04T11:00:00Z");
  const end = new Date("2026-11-04T12:30:00Z");
  test("formats in the zone given", () => {
    expect(eventWhen(start, end, "Asia/Shanghai")).toBe("Wed, Nov 4 · 7:00–8:30 PM");
    expect(eventWhen(start, end, "America/Denver")).toBe("Wed, Nov 4 · 4:00–5:30 AM");
    expect(eventWhen(start, new Date("2026-11-05T08:00:00Z"), "Asia/Shanghai")).toBe("Wed, Nov 4 · 7:00 PM–Thu, Nov 5 4:00 PM");
  });
  test("a row shows how long it takes, saying AM or PM once when it can", () => {
    expect(timeRange(start, end, "Asia/Shanghai")).toBe("7:00–8:30 PM");
    expect(timeRange(new Date("2026-11-04T03:00:00Z"), new Date("2026-11-04T05:00:00Z"), "Asia/Shanghai")).toBe("11:00 AM–1:00 PM");
    expect(timeRange(start, new Date("2026-11-05T08:00:00Z"), "Asia/Shanghai")).toBe("7:00 PM–Thu, Nov 5 4:00 PM");
  });
  test("shows the community line only when the offsets differ", () => {
    expect(eventTimeLines(start, end, me("America/Denver", "Asia/Shanghai"))).toMatchObject({ mineZone: "UTC-7", community: "Wed, Nov 4 · 7:00–8:30 PM", communityZone: "UTC+8" });
    expect(eventTimeLines(start, end, me("Asia/Shanghai", "Asia/Shanghai")).community).toBeNull();
    expect(eventTimeLines(start, end, me("Asia/Shanghai", null)).community).toBeNull();
  });
  test("list rows add the community's clock only when it differs", () => {
    expect(eventRowTime(start, me("America/Denver", "Asia/Shanghai"))).toEqual({ time: "4:00 AM", community: "7:00 PM" });
    expect(eventRowTime(start, me("Asia/Shanghai", "Asia/Shanghai"))).toEqual({ time: "7:00 PM", community: null });
  });
  test("date tile and month heading follow the saved zone rather than the device's", () => {
    const lateUtc = new Date("2026-12-31T23:30:00Z"); // Dec 31 in New York, Jan 1 2027 in Shanghai
    setSavedTimeZone("America/New_York");
    expect(eventDateParts(lateUtc)).toEqual({ day: 31, month: "Dec" });
    expect(eventMonthHeading(lateUtc)).toBe("December 2026");
    setSavedTimeZone("Asia/Shanghai");
    expect(eventDateParts(lateUtc)).toEqual({ day: 1, month: "Jan" });
    expect(eventMonthHeading(lateUtc)).toBe("January 2027");
  });
  test("offset labels", () => {
    expect(offsetLabel(330)).toBe("UTC+5:30");
    expect(offsetLabel(-420)).toBe("UTC-7");
  });
});
