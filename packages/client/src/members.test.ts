import { expect, test } from "bun:test";
import { isBlockable, tagTextColor } from "./members";

test("human admins and moderators cannot be blocked; members and agents can", () => {
  expect(isBlockable({ kind: "human", role: "admin" })).toBe(false);
  expect(isBlockable({ kind: "human", role: "moderator" })).toBe(false);
  expect(isBlockable({ kind: "human", role: "member" })).toBe(true);
  expect(isBlockable({ kind: "agent", role: "admin" })).toBe(true);
  // Older payloads without a role: offer it and let the server decide.
  expect(isBlockable({ kind: "human" })).toBe(true);
});

test("tag text is dark on light backgrounds and white on dark ones", () => {
  expect(tagTextColor("#fde9d9")).toBe("#26231f");
  expect(tagTextColor("#1e293b")).toBe("#ffffff");
  expect(tagTextColor("not a colour")).toBe("#26231f");
});
