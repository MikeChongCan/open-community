import { expect, test } from "bun:test";
import { createHubStore, nameRowHidden } from "./hub";

const long = { contentHeight: 2000, viewportHeight: 600 };

test("the name row leaves on the way down and returns only at the top", () => {
  expect(nameRowHidden(false, { ...long, y: 10 }, 52)).toBe(false);
  expect(nameRowHidden(false, { ...long, y: 80 }, 52)).toBe(true);
  expect(nameRowHidden(true, { ...long, y: 30 }, 52)).toBe(true);
  expect(nameRowHidden(true, { ...long, y: 0 }, 52)).toBe(false);
});

test("a page that barely scrolls keeps the row", () => {
  expect(nameRowHidden(false, { y: 40, contentHeight: 660, viewportHeight: 600 }, 52)).toBe(false);
});

test("each page keeps its own state, and readers hear only of changes", () => {
  const hub = createHubStore(52);
  let changes = 0;
  hub.subscribe(() => changes++);
  hub.report("spaces", { ...long, y: 80 });
  hub.report("spaces", { ...long, y: 120 });
  expect([hub.hidden("spaces"), hub.hidden("members"), changes]).toEqual([true, false, 1]);
});
