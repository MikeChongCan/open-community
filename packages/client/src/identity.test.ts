import { expect, test } from "bun:test";
import { contrastRatio } from "@terminus/contract";
import { avatarFill, avatarInitials } from "./identity";

test("white initials are readable on every name's colour", () => {
  for (let i = 0; i < 2000; i++) expect(contrastRatio(avatarFill(`Member ${i}`), "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
});

test("one name always has one colour", () => {
  expect(avatarFill("Mia Chen")).toBe(avatarFill("Mia Chen"));
  expect(avatarFill("Mia Chen")).not.toBe(avatarFill("Jonas Weber"));
});

test("initials", () => {
  expect(["Alex Chen", "Maya Lin Brooks", "Alice", "陈明", "🦊 Fox", "  "].map(avatarInitials)).toEqual(["AC", "ML", "A", "陈", "🦊F", ""]);
});
