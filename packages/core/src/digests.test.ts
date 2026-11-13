import { expect, test } from "bun:test";
import { dailyPeriod, weeklyPeriod } from "./digests";
import { readUnsubscribeToken, unsubscribeToken } from "./notification-prefs";

test("digest periods: UTC day and ISO week", () => {
  expect(dailyPeriod(new Date("2026-10-13T23:30:00Z"))).toBe("2026-10-13");
  expect(weeklyPeriod(new Date("2026-10-13T08:00:00Z"))).toBe("2026-W42");
  // ISO weeks start on Monday and the first week holds the year's first Thursday.
  expect(weeklyPeriod(new Date("2026-01-01T00:00:00Z"))).toBe("2026-W01");
  expect(weeklyPeriod(new Date("2027-01-01T00:00:00Z"))).toBe("2026-W53");
  expect(weeklyPeriod(new Date("2026-10-18T23:59:59Z"))).toBe("2026-W42");
  expect(weeklyPeriod(new Date("2026-10-19T00:00:00Z"))).toBe("2026-W43");
});

test("unsubscribe tokens: signed per member and list", () => {
  const id = "01a1362d-147e-74e0-9e55-4b0b815cb8f7";
  const token = unsubscribeToken("secret-a", id, "weekly");
  expect(readUnsubscribeToken("secret-a", token)).toEqual({ actorId: id, list: "weekly" });
  expect(readUnsubscribeToken("secret-b", token)).toBeNull();
  const [, sig] = token.split(".");
  expect(readUnsubscribeToken("secret-a", `${Buffer.from(`${id}.email`).toString("base64url")}.${sig}`)).toBeNull();
  expect(readUnsubscribeToken("secret-a", "garbage")).toBeNull();
});
