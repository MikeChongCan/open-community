import { expect, test } from "bun:test";
import { titleText } from "./title";

test("an emoji that ends a title stays with the last word", () => {
  expect(titleText("We closed our first renewal 🎉")).toBe("We closed our first renewal\u00A0🎉");
  expect(titleText("Shipped 🚀 🎉")).toBe("Shipped\u00A0🚀\u00A0🎉");
  expect(titleText("Thanks ❤️ 👨‍👩‍👧")).toBe("Thanks\u00A0❤️\u00A0👨‍👩‍👧");
  expect(titleText("续约成功了🎉")).toBe("续约成功了\u2060🎉");
});

test("every other title is left as it is", () => {
  for (const title of ["", "Plain title", "🎉 First", "Mid 🎉 sentence", "🎉", "Version 2.0"]) expect(titleText(title)).toBe(title);
});
