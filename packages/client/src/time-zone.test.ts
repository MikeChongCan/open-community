import { afterEach, beforeEach, expect, test } from "bun:test";
import { i18n } from "@lingui/core";
import { QueryClient } from "@tanstack/react-query";
import { formatChatTime, formatClock, formatDate, formatRelative, formatTime } from "./format";
import { formatEventNotification } from "./notifications";
import { deviceTimeZone, followSavedTimeZone, setSavedTimeZone, viewerTimeZone, zonedInstant, zonedParts } from "./time-zone";

beforeEach(() => i18n.loadAndActivate({ locale: "en", messages: {} }));
afterEach(() => setSavedTimeZone(null));

const device = deviceTimeZone()!;

test("times are shown in the saved zone, and in the device's when none is saved", () => {
  const at = new Date("2026-12-24T23:30:00Z");
  expect(viewerTimeZone()).toBe(device);
  setSavedTimeZone("Asia/Tokyo");
  expect(formatDate(at)).toBe("December 25, 2026");
  expect(formatClock(at)).toBe("8:30 AM");
  expect(formatTime(at)).toBe("December 25 at 8:30 AM");
  setSavedTimeZone("America/Denver");
  expect(formatDate(at)).toBe("December 24, 2026");
  expect(formatClock(at)).toBe("4:30 PM");
  expect(formatEventNotification({ startsAt: at.toISOString(), timezone: "Asia/Tokyo", eventTitle: "Demo" })).toMatch(/^Demo \(Thu, Dec 24.* 4:30 PM MST\)$/);
  setSavedTimeZone("Not/AZone");
  expect(viewerTimeZone()).toBe(device);
});

test("today and yesterday are the viewer's days, not the device's", () => {
  const sent = new Date("2026-12-23T23:00:00Z");
  const now = new Date("2026-12-24T14:00:00Z");
  setSavedTimeZone("Asia/Tokyo"); // both on the 24th
  expect(formatRelative(sent, now)).toBe("today 8:00 AM");
  expect(formatChatTime(sent, now)).toBe("8:00 AM");
  setSavedTimeZone("Europe/London"); // the 23rd, then the 24th
  expect(formatRelative(sent, now)).toBe("yesterday 11:00 PM");
  expect(formatChatTime(sent, now)).toBe("12/23 11:00 PM");
});

test("a wall time means one instant across clock changes", () => {
  const at = (day: string, h: number, m: number) => zonedInstant(day, h, m, "America/New_York").toISOString();
  expect(at("2026-12-24", 19, 0)).toBe("2026-12-25T00:00:00.000Z");
  expect(at("2026-03-08", 1, 59)).toBe("2026-03-08T06:59:00.000Z");
  // 02:30 does not exist that night: an hour later.
  expect(at("2026-03-08", 2, 30)).toBe("2026-03-08T07:30:00.000Z");
  expect(at("2026-03-08", 3, 0)).toBe("2026-03-08T07:00:00.000Z");
  // 01:30 happens twice on 1 November: the first one.
  expect(at("2026-11-01", 1, 30)).toBe("2026-11-01T05:30:00.000Z");
  expect(zonedParts(new Date("2026-11-01T06:30:00Z"), "America/New_York")).toMatchObject({ hour: 1, minute: 30, offsetMinutes: -300 });
  expect(Number.isNaN(zonedInstant("", 0, 0).getTime())).toBe(true);
});

test("the saved zone follows me.get, and screens redraw when it changes", () => {
  const client = new QueryClient();
  let redraws = 0;
  const off = i18n.on("change", () => redraws++);
  const stop = followSavedTimeZone(client, ["me"]);
  const zone = device === "Asia/Tokyo" ? "Europe/London" : "Asia/Tokyo";
  client.setQueryData(["me"], { timezone: zone });
  return new Promise<void>((done) => setTimeout(done, 10)).then(() => {
    expect(viewerTimeZone()).toBe(zone);
    expect(redraws).toBe(1);
    client.setQueryData(["other"], { timezone: "Pacific/Auckland" });
    client.clear();
    return new Promise<void>((done) => setTimeout(done, 10)).then(() => {
      expect(viewerTimeZone()).toBe(device);
      expect(redraws).toBe(2);
      stop();
      off();
    });
  });
});
