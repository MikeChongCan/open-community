import { expect, test } from "bun:test";
import { eventSpaces, postSpaces } from "./posting";
import type { Me, SpaceSummary } from "./types";

const space = (id: string, over: Partial<Record<"type" | "isMember" | "writeMinLevel", unknown>> & { membersCanPost?: boolean } = {}) =>
  ({ id, type: "posts", isMember: true, writeMinLevel: 1, ...over, postSettings: { membersCanPost: over.membersCanPost ?? true } }) as unknown as SpaceSummary;
const me = (role: string, level = 1) => ({ role, level, kind: "human" }) as unknown as Me;

test("New post offers only the spaces that would take it", () => {
  const spaces = [space("announcements", { membersCanPost: false }), space("level3", { writeMinLevel: 3 }), space("open"), space("unjoined", { isMember: false })];
  expect(postSpaces(spaces, me("member")).map((s) => s.id)).toEqual(["open"]);
  expect(postSpaces(spaces, me("member", 3)).map((s) => s.id)).toEqual(["level3", "open"]);
  expect(postSpaces(spaces, me("moderator")).map((s) => s.id)).toEqual(["announcements", "level3", "open"]);
  expect(postSpaces(spaces, undefined)).toEqual([]);
});

test("an admin can create events in a space they have not joined; a member cannot", () => {
  const spaces = [space("events", { type: "events", isMember: false })];
  expect(eventSpaces(spaces, me("admin")).length).toBe(1);
  expect(eventSpaces(spaces, me("member")).length).toBe(0);
});
