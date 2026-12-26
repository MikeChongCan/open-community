import { expect, test } from "bun:test";
import { brandColorReadable, brandContrast, brandTokens, contrastRatio, HERE_CONTRAST, MIN_BRAND_CONTRAST, mixOklab } from "./brand";

// Pixels Chromium paints for color-mix(in oklab, color share, base).
const CHROMIUM: [string, number, string, string][] = [
  ["#3354E8", 0.12, "#FFFFFF", "#E4ECFF"],
  ["#3354E8", 0.62, "#FFFFFF", "#799BF6"],
  ["#0F766E", 0.78, "#000000", "#07534D"],
  ["#0F766E", 0.26, "#111216", "#182A2B"],
  ["#A21CAF", 0.62, "#FFFFFF", "#C97FD0"],
  ["#000000", 0.62, "#FFFFFF", "#424242"],
  ["#C2410C", 0.35, "#FFFFFF", "#F0BFAF"],
];

test("mixOklab matches the browser's color-mix(in oklab)", () => {
  for (const [color, share, base, want] of CHROMIUM) {
    const got = mixOklab(color, share, base);
    for (const i of [1, 3, 5]) expect(Math.abs(Number.parseInt(got.slice(i, i + 2), 16) - Number.parseInt(want.slice(i, i + 2), 16))).toBeLessThanOrEqual(1);
  }
});

const steps = [0, 51, 102, 153, 204, 255];
const EVERY = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`)));
/** The page, the sidebar and a card, per theme: what brand-coloured text is written on. */
const SURFACES = { light: ["#F5F6F7", "#EBEEF2", "#FFFFFF"], dark: ["#0F1115", "#262932", "#1B1E25"] };

test("a colour must read on the off-white page and sidebar, not only on white", () => {
  expect(contrastRatio("#767676", "#FFFFFF")).toBeGreaterThanOrEqual(MIN_BRAND_CONTRAST);
  expect(brandColorReadable("#767676")).toBe(false);
  expect(brandColorReadable("#6C6C6C")).toBe(true);
  expect(brandColorReadable("blue")).toBe(false);
});

test("an accepted colour is used as it is", () => {
  const accepted = EVERY.filter(brandColorReadable);
  expect(accepted.length).toBeGreaterThan(50);
  expect(accepted.filter((brand) => brandTokens(brand, "light").primary !== brand.toUpperCase())).toEqual([]);
});

test("any saved colour, also one too light to choose today, gives readable tokens in both themes", () => {
  const failures = [...EVERY, "#767676"].flatMap((brand) =>
    (["light", "dark"] as const).flatMap((theme) => {
      const t = brandTokens(brand, theme);
      const pairs: [string, string, string][] = [
        ["primaryForeground/primary", t.primaryForeground, t.primary],
        ["accentForeground/accent", t.accentForeground, t.accent],
        ["accentForeground/here", t.accentForeground, t.here],
        ...SURFACES[theme].flatMap((s): [string, string, string][] => [
          [`primary/${s}`, t.primary, s],
          [`accentForeground/${s}`, t.accentForeground, s],
        ]),
      ];
      return pairs.filter(([, a, b]) => contrastRatio(a, b) < MIN_BRAND_CONTRAST).map(([name]) => `${brand} ${theme} ${name}`);
    }),
  );
  expect(failures).toEqual([]);
});

test("the dark accent tint shows on the page and the sidebar, also for a near-black brand", () => {
  // The web's dark page and sidebar. A tint that equals them marks nothing.
  const faint = EVERY.filter((brand) => contrastRatio(brandTokens(brand, "dark").accent, "#0F1115") < 1.15);
  expect(faint).toEqual([]);
});

test("where you are stands off the page and the sidebar in any colour, both themes", () => {
  // The web's page and sidebar; in dark the sidebar is the page.
  const around = { light: ["#F5F6F7", "#EBEEF2"], dark: ["#0F1115"] };
  const faint = [...EVERY, "#767676"].flatMap((brand) =>
    (["light", "dark"] as const).filter((theme) => around[theme].some((surface) => contrastRatio(brandTokens(brand, theme).here, surface) < HERE_CONTRAST[theme])).map((theme) => `${brand} ${theme}`),
  );
  expect(faint).toEqual([]);
  expect(Math.min(HERE_CONTRAST.light, HERE_CONTRAST.dark)).toBeGreaterThanOrEqual(1.25);
});

test("a colour is darkened no more than it needs", () => {
  const darkened = brandTokens("#767676", "light").primary;
  expect(brandContrast(darkened)).toBeLessThan(MIN_BRAND_CONTRAST + 0.4);
});
