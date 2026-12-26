import { expect, test } from "bun:test";
import { fitCount } from "./fit";

test("everything shows when it fits, without room for More", () => {
  expect(fitCount([50, 50, 50], 60, 4, 158)).toBe(3);
});

test("what does not fit leaves room for More and its gap", () => {
  // 50 + 4 + 50 + 4 + 60 = 168.
  expect(fitCount([50, 50, 50, 50], 60, 4, 168)).toBe(2);
  expect(fitCount([50, 50, 50, 50], 60, 4, 167)).toBe(1);
});

test("a longer language moves more items into More", () => {
  const short = [58, 70, 74, 66, 84];
  const long = short.map((w) => w * 1.4);
  expect(fitCount(long, 70, 4, 359)).toBeLessThan(fitCount(short, 70, 4, 359));
});

test("the first item always shows, and a rounding error cuts nothing", () => {
  expect(fitCount([200, 50], 60, 4, 100)).toBe(1);
  expect(fitCount([50.2, 50.2], 60, 4, 104)).toBe(2);
  expect(fitCount([], 60, 4, 100)).toBe(0);
});
