import { expect, test } from "bun:test";
import { SHORT_VIEWPORT, visibleBox } from "./viewport";

test("the box is what the on-screen keyboard leaves", () => {
  expect(visibleBox({ offsetTop: 0, height: 844, scale: 1 })).toEqual({ top: 0, height: 844, short: false });
  // iOS keeps the layout viewport and may pan it to reveal the field: the box follows.
  expect(visibleBox({ offsetTop: 120.4, height: 420.6, scale: 1 })).toEqual({ top: 120, height: 421, short: true });
});

test("short starts below the threshold", () => {
  expect(visibleBox({ offsetTop: 0, height: SHORT_VIEWPORT, scale: 1 })?.short).toBe(false);
  expect(visibleBox({ offsetTop: 0, height: SHORT_VIEWPORT - 1, scale: 1 })?.short).toBe(true);
});

test("a pinch-zoomed page keeps its layout", () => {
  expect(visibleBox({ offsetTop: 200, height: 300, scale: 2 })).toBeNull();
});
