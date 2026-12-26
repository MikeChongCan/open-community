import { expect, test } from "bun:test";
import { contrastRatio } from "@terminus/contract";
import { isBlockable, tagColors, tagTextColor } from "./members";

test("human admins and moderators cannot be blocked; members and agents can", () => {
  expect(isBlockable({ kind: "human", role: "admin" })).toBe(false);
  expect(isBlockable({ kind: "human", role: "moderator" })).toBe(false);
  expect(isBlockable({ kind: "human", role: "member" })).toBe(true);
  expect(isBlockable({ kind: "agent", role: "admin" })).toBe(true);
  // Older payloads without a role: offer it and let the server decide.
  expect(isBlockable({ kind: "human" })).toBe(true);
});

test("tag text is dark on light backgrounds and white on dark ones", () => {
  expect(tagTextColor("#fde9d9")).toBe("#26231f");
  expect(tagTextColor("#1e293b")).toBe("#ffffff");
  expect(tagTextColor("not a colour")).toBe("#26231f");
});

const steps = [0, 51, 102, 153, 204, 255];
const hex = (v: number) => v.toString(16).padStart(2, "0");
/** A grid over every hue and lightness an admin can pick, and the pastels tags usually are. */
const EVERY = [...steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${hex(r)}${hex(g)}${hex(b)}`))), "#fde9d9", "#e8edff", "#fff3c4", "#dcfce7", "#f3e8ff", "#777777"];

test("every tag colour reads at 4.5:1 in both themes", () => {
  const failing = EVERY.flatMap((color) =>
    (["light", "dark"] as const).flatMap((theme) => {
      const { background, text } = tagColors(color, theme);
      return contrastRatio(text, background) < 4.5 ? [`${color} ${theme}`] : [];
    }),
  );
  expect(failing).toEqual([]);
});

test("the dark chip is a deep tint under light text, and keeps the tag's hue", () => {
  const channels = (color: string) => [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16)) as [number, number, number];
  for (const color of EVERY) {
    const { background, text } = tagColors(color, "dark");
    expect(contrastRatio(background, "#000000")).toBeLessThan(2.5);
    expect(contrastRatio(text, "#000000")).toBeGreaterThan(12);
  }
  for (const [color, strongest] of [["#fde9d9", 0], ["#dcfce7", 1], ["#e8edff", 2]] as const) {
    const background = channels(tagColors(color, "dark").background);
    expect(background.indexOf(Math.max(...background))).toBe(strongest);
  }
  expect(tagColors("not a colour", "dark")).toEqual(tagColors("#808080", "dark"));
});
