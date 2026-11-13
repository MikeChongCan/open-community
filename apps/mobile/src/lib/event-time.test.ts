import { describe, expect, test } from "bun:test";
import { eventRowTime, eventTimeLines, eventWhen, offsetLabel } from "./event-time";

describe("event time", () => {
  const start = new Date("2026-11-04T11:00:00Z");
  const end = new Date("2026-11-04T12:30:00Z");
  test("formats in the zone given", () => {
    expect(eventWhen(start, end, "Asia/Shanghai")).toBe("11月4日 周三 · 19:00–20:30");
    expect(eventWhen(start, end, "America/Denver")).toBe("11月4日 周三 · 04:00–05:30");
  });
  test("shows the community line only when the offsets differ", () => {
    const me = (timezone: string, community: string | null) => ({ timezone, community: { timezone: community } }) as never;
    expect(eventTimeLines(start, end, me("America/Denver", "Asia/Shanghai"))).toMatchObject({ mineZone: "UTC-7", community: "11月4日 周三 · 19:00–20:30", communityZone: "UTC+8" });
    expect(eventTimeLines(start, end, me("Asia/Shanghai", "Asia/Shanghai")).community).toBeNull();
    expect(eventTimeLines(start, end, me("Asia/Shanghai", null)).community).toBeNull();
  });
  test("list rows add the community's clock only when it differs", () => {
    const me = (timezone: string, community: string) => ({ timezone, community: { timezone: community } }) as never;
    expect(eventRowTime(start, me("America/Denver", "Asia/Shanghai"))).toEqual({ time: "04:00", community: "19:00" });
    expect(eventRowTime(start, me("Asia/Shanghai", "Asia/Shanghai"))).toEqual({ time: "19:00", community: null });
  });
  test("offset labels", () => {
    expect(offsetLabel(330)).toBe("UTC+5:30");
    expect(offsetLabel(-420)).toBe("UTC-7");
  });
});
