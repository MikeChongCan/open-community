import { expect, mock, test } from "bun:test";

// The Lingui macros are compiled away by Vite; here they only need to return the English text.
const text = (parts: TemplateStringsArray, ...values: unknown[]) => String.raw({ raw: parts }, ...values);
mock.module("@lingui/core/macro", () => ({ t: text, msg: text, plural: () => "" }));
const { byMyPlace, dateBlock, eventWhen } = await import("@/lib/events");

test("an event card's date block and its time line name the same day", () => {
  const event = { startsAt: new Date("2026-12-24T23:30:00Z"), endsAt: new Date("2026-12-25T01:00:00Z"), series: null };
  for (const [zone, day, weekday] of [["Asia/Taipei", "25", "Fri"], ["America/Denver", "24", "Thu"]] as const) {
    expect(dateBlock(event, zone)).toMatchObject({ month: "Dec", day, week: weekday });
    expect(eventWhen(event, { timeZone: zone })).toStartWith(`${weekday}, December ${day} · `);
  }
});

test("my events keep confirmed places apart from waitlist places, each in start order", () => {
  const events = (["waitlist", "going", "waitlist", "going"] as const).map((rsvp, id) => ({ id, viewer: { rsvp } }));
  const { going, waitlist } = byMyPlace(events);
  expect([going.map((e) => e.id), waitlist.map((e) => e.id)]).toEqual([[1, 3], [0, 2]]);
});
