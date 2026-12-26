import { expect, test } from "bun:test";
import { pageCreates, SIDEBAR_QUERY } from "./shell";

const member = { admin: false, canCreateEvent: false };
const staff = { admin: true, canCreateEvent: true };

test("a page with its own composer or create button leaves the phone header without one", () => {
  expect(pageCreates("/", member)).toBe(true);
  expect(pageCreates("/events", staff)).toBe(true);
  expect(pageCreates("/courses", staff)).toBe(true);
  expect(pageCreates("/messages", member)).toBe(true);
  expect(pageCreates("/spaces/x", member, { type: "posts", isMember: true, canPost: true })).toBe(true);
  expect(pageCreates("/spaces/x", member, { type: "chat", isMember: true, canPost: false })).toBe(true);
});

test("elsewhere the header offers a new post", () => {
  for (const path of ["/events", "/courses", "/members", "/leaderboard", "/search", "/members/x"]) expect([path, pageCreates(path, member)]).toEqual([path, false]);
  // An announcement space, or one not yet joined: nothing to write with on the page.
  expect(pageCreates("/spaces/x", member, { type: "posts", isMember: true, canPost: false })).toBe(false);
  expect(pageCreates("/spaces/x", member, { type: "posts", isMember: false, canPost: true })).toBe(false);
});

test("the sidebar's width is the stylesheet's lg, and shell is narrower", async () => {
  const css = await Bun.file(new URL("../styles.css", import.meta.url)).text();
  const shell = Number(/--breakpoint-shell: (\d+)rem/.exec(css)![1]);
  expect(shell * 16).toBe(768);
  expect(SIDEBAR_QUERY).toBe("(min-width: 64rem)");
});
