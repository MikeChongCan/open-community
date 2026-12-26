import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { communityIcons, materialIcons } from "./material-icons";

const src = path.join(import.meta.dir, "..");
// eslint-disable-next-line @typescript-eslint/no-require-imports -- a path resolved at run time
const glyphs = (family: string) => require(require.resolve(`@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/${family}.json`)) as Record<string, number>;

/** SF Symbol names written where Android draws an icon: a dotted name on a line that names a symbol or an icon. */
function usedSymbols() {
  const used = new Set<string>();
  for (const file of new Bun.Glob("**/*.{ts,tsx}").scanSync(src)) {
    if (/\.(ios|test)\.|symbol|material-icons/.test(file)) continue;
    for (const line of readFileSync(path.join(src, file), "utf8").split("\n")) {
      if (!/Symbol|systemImage|icon/i.test(line)) continue;
      for (const [, name] of line.matchAll(/"([a-z0-9]+(?:\.[a-z0-9]+)+)"/g)) used.add(name!);
    }
  }
  return [...used];
}

test("every SF Symbol name a screen uses has a Material icon on Android", () => {
  const material = glyphs("MaterialIcons");
  const used = usedSymbols();
  expect(used.length).toBeGreaterThan(20);
  expect(used.filter((name) => !(name in communityIcons) && !((materialIcons[name] ?? name.replace(/\./g, "-")) in material))).toEqual([]);
});

test("every mapped icon is a real glyph", () => {
  const material = glyphs("MaterialIcons");
  const community = glyphs("MaterialCommunityIcons");
  expect(Object.values(materialIcons).filter((glyph) => !(glyph in material))).toEqual([]);
  expect(Object.values(communityIcons).filter((glyph) => !(glyph in community))).toEqual([]);
});
