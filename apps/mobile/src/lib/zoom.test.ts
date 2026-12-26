import { expect, test } from "bun:test";
import { bounded, fitted, pinched } from "./zoom";

const page = { width: 400, height: 800 };
const landscape = fitted(page, 2);

test("a picture is fitted to the page, and fills it until its size is known", () => {
  expect(landscape).toEqual({ width: 400, height: 200 });
  expect(fitted(page, 0.25)).toEqual({ width: 200, height: 800 });
  expect(fitted(page, null)).toEqual(page);
});

test("a zoomed picture can't be dragged off the screen", () => {
  // At 4x the landscape is 1600x800: it can move sideways, not up or down.
  expect(bounded({ scale: 4, x: 9999, y: 9999 }, page, landscape)).toEqual({ scale: 4, x: 600, y: 0 });
});

test("zoom stays between fitted and 4x, and returns to the centre", () => {
  expect(pinched({ scale: 2, x: 100, y: 0 }, 0.1, { x: 0, y: 0 }, page, landscape)).toEqual({ scale: 1, x: 0, y: 0 });
  expect(pinched({ scale: 3, x: 0, y: 0 }, 9, { x: 200, y: 400 }, page, landscape).scale).toBe(4);
});

test("what is between the fingers stays there", () => {
  const next = pinched({ scale: 1, x: 0, y: 0 }, 2, { x: 300, y: 400 }, page, landscape);
  expect(next).toEqual({ scale: 2, x: -100, y: 0 });
});
