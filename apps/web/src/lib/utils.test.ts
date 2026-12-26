import { expect, test } from "bun:test";
import { cn } from "./utils";

test("every size of the type scale survives a text colour next to it", async () => {
  const css = await Bun.file(new URL("../styles.css", import.meta.url)).text();
  const sizes = [...css.matchAll(/--text-([\w-]+?): /g)].map(([, name]) => name!).filter((name) => !name.includes("--"));
  expect(sizes.length).toBeGreaterThan(5);
  expect(sizes.filter((size) => cn(`text-${size}`, "text-foreground") !== `text-${size} text-foreground`)).toEqual([]);
});
