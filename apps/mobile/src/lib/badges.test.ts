import { expect, test } from "bun:test";
import { badge, messagesForYou } from "./badges";

test("the Messages badge counts people writing to you, not busy rooms or muted ones", () => {
  const rooms = [
    { kind: "dm", muted: false, unreadCount: 2 },
    { kind: "group", muted: false, unreadCount: 1 },
    { kind: "space", muted: false, unreadCount: 40 },
    { kind: "dm", muted: true, unreadCount: 7 },
  ];
  expect(badge(messagesForYou(rooms))).toBe("3");
  expect(badge(messagesForYou(rooms.slice(2)))).toBeUndefined();
});

test("a large count stays short", () => {
  expect(badge(100)).toBe("99+");
  expect(badge(undefined)).toBeUndefined();
});
