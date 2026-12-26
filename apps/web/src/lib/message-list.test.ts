import { expect, test } from "bun:test";
import { continues, firstNew } from "@/lib/message-list";

const message = (id: string, author: string, minute = 0, deleted = false) => ({ id, deleted, author: { id: author }, createdAt: new Date(Date.UTC(2026, 0, 5, 12, minute)) });

test("one person's messages group within five minutes, and not across people or a deleted one", () => {
  const first = message("1", "ann");
  expect(continues(first, message("2", "ann", 4))).toBe(true);
  expect(continues(first, message("2", "ann", 5))).toBe(false);
  expect(continues(first, message("2", "bob", 1))).toBe(false);
  expect(continues(message("1", "ann", 0, true), message("2", "ann", 1))).toBe(false);
});

test("the new-messages line sits above the first message from someone else past what was read", () => {
  const items = [message("1", "ann"), message("2", "me"), message("3", "me"), message("4", "ann"), message("5", "ann")];
  expect(firstNew(items, { after: "2" }, "me", false)).toBe(3);
  expect(firstNew(items, { after: "5" }, "me", false)).toBe(-1);
  expect(firstNew(items, undefined, "me", false)).toBe(-1);
  // Marked unread from a message, my own included.
  expect(firstNew(items, { from: "2" }, "me", true)).toBe(1);
  // Nothing read yet: the top is the boundary only once there is nothing older to load.
  expect(firstNew(items, { after: null }, "me", false)).toBe(0);
  expect(firstNew(items, { after: null }, "me", true)).toBe(-1);
});
