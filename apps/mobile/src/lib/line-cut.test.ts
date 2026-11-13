import { expect, test } from "bun:test";
import { wholeLineCut } from "./line-cut";

const para = (y: number, lines: number) => ({ y, height: lines * 24, paragraph: true });

test("a limit inside a paragraph cuts after a whole line, past the gap between blocks", () => {
  // Two 3-line paragraphs, 8 apart: the second starts at 80. Six lines (144) would end mid-line 4 of the paragraph.
  expect(wholeLineCut([para(0, 3), para(80, 3)], 144, 24)).toBe(80 + 2 * 24);
});

test("everything that fits stays whole", () => {
  expect(wholeLineCut([para(0, 2), para(56, 2)], 200, 24)).toBe(104);
});

test("a block that is not a paragraph is dropped whole rather than cut", () => {
  expect(wholeLineCut([para(0, 2), { y: 56, height: 100, paragraph: false }], 120, 24)).toBe(48);
});
