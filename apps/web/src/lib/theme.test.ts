import { expect, test } from "bun:test";
import { brandVars } from "./theme";

test("the stylesheet reads every brand value the app sets", async () => {
  const css = await Bun.file(new URL("../styles.css", import.meta.url)).text();
  const unread = Object.keys(brandVars("#111111")).filter((name) => !css.includes(`var(${name})`));
  expect(unread).toEqual([]);
});
