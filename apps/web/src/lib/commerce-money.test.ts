import { expect, test } from "bun:test";
import { currencyDigits, toMinor } from "@/lib/money";

test("zero-decimal currencies take whole amounts only", () => {
  expect(currencyDigits("jpy")).toBe(0);
  expect(toMinor("1000", "jpy")).toBe(1000);
  expect(toMinor("1000.5", "jpy")).toBeNull();
  expect(toMinor("49.5", "jpy")).toBeNull();
});

test("two-decimal currencies keep up to 2 decimals", () => {
  expect(toMinor("49.5", "usd")).toBe(4950);
  expect(toMinor("49.55", "usd")).toBe(4955);
  expect(toMinor("1000", "USD")).toBe(100000);
  expect(toMinor("49.555", "usd")).toBeNull();
});

test("non-positive amounts are null", () => {
  expect(toMinor("0", "usd")).toBeNull();
  expect(toMinor("0", "jpy")).toBeNull();
  expect(toMinor("0.00", "usd")).toBeNull();
});
