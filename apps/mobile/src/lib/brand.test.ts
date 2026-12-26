import { describe, expect, test } from "bun:test";
import { brandTokens, contrastRatio } from "@terminus/client";
import { brandRoles, brandVariables, createBrandStore, memoByBrand, parseBrand, withBrand, type Brand } from "./brand";

const PLUM = "#7A2E8E";
const GREEN = "#1F6F43";

/** A device: what is saved on it survives into the next `open()`, as a pref survives an app restart. */
function device(initial: string | null = null) {
  let disk = initial;
  return {
    open() {
      const painted: Brand[] = [];
      const store = createBrandStore({ load: async () => disk, save: (text) => (disk = text), paint: (brand) => painted.push(brand) });
      return { store, painted };
    },
  };
}

describe("brand store", () => {
  test("starts on the default and follows the community's colour", () => {
    const { store, painted } = device().open();
    expect(store.get()).toBeNull();
    store.show("a", "#7a2e8e");
    expect(store.get()).toBe(PLUM);
    expect(painted).toEqual([PLUM]);
  });

  test("tells subscribers once per change, not for a repeat", () => {
    const { store, painted } = device().open();
    let calls = 0;
    const stop = store.subscribe(() => calls++);
    store.show("a", PLUM);
    store.show("a", PLUM);
    expect([calls, painted.length]).toEqual([1, 1]);
    stop();
    store.show("a", GREEN);
    expect(calls).toBe(1);
  });

  test("a cold start shows the last community's colour before any about data", async () => {
    const phone = device();
    phone.open().store.show("a", PLUM);
    const next = phone.open();
    await next.store.restore();
    expect(next.store.get()).toBe(PLUM);
    expect(next.painted).toEqual([PLUM]);
    next.store.show("a", undefined);
    expect(next.store.get()).toBe(PLUM);
  });

  test("switching community takes that community's remembered colour, else the default", () => {
    const { store } = device().open();
    store.show("a", PLUM);
    store.show("b", undefined);
    expect(store.get()).toBeNull();
    store.show("b", GREEN);
    store.show("a", undefined);
    expect(store.get()).toBe(PLUM);
  });

  test("a community that returns to the default is forgotten", async () => {
    const phone = device();
    const { store } = phone.open();
    store.show("a", PLUM);
    store.show("a", null);
    expect(store.get()).toBeNull();
    const next = phone.open().store;
    await next.restore();
    next.show("a", undefined);
    expect(next.get()).toBeNull();
  });

  test("sign-out is the default now and on the next cold start", async () => {
    const phone = device();
    const { store } = phone.open();
    store.show("a", PLUM);
    store.reset();
    expect(store.get()).toBeNull();
    const next = phone.open().store;
    await next.restore();
    expect(next.get()).toBeNull();
  });

  test("a saved colour too light to read is kept and darkened where it is painted", () => {
    const { store } = device().open();
    store.show("a", "#767676");
    expect(store.get()).toBe("#767676");
    expect(contrastRatio(brandTokens(store.get()!, "light").primary, "#EBEEF2")).toBeGreaterThanOrEqual(4.5);
  });

  test("text that is not a colour is the default", () => {
    const { store } = device().open();
    for (const color of ["plum", "#FFF", ""]) {
      store.show("a", color);
      expect([color, store.get()]).toEqual([color, null]);
    }
  });

  test("damaged or tampered saved text is ignored", async () => {
    for (const text of ["{oops", "null", "[]", '{"community":"a","colors":{"a":"yellow"}}', '{"community":4,"colors":{"4":"#7A2E8E"}}']) {
      const { store } = device(text).open();
      await store.restore();
      expect([text, store.get()]).toEqual([text, null]);
    }
  });
});

describe("brand palette", () => {
  const base = { primary: "#3354E8", primaryForeground: "#FFFFFF", accent: "#E8EDFF", accentForeground: "#2440B8", card: "#FFFFFF" };

  test("the default keeps its own values, not the ones mixed from the default colour", () => {
    expect(withBrand(base, null, "light")).toBe(base);
    expect(brandRoles(null, "dark", () => "#123456")).toEqual({});
    expect(parseBrand(null)).toBeNull();
  });

  test("a brand replaces exactly the four brand tokens, with the values shared with the web", () => {
    for (const scheme of ["light", "dark"] as const) {
      expect(withBrand(base, PLUM, scheme)).toEqual({ ...brandTokens(PLUM, scheme), card: "#FFFFFF" });
    }
    expect(brandVariables(brandTokens(PLUM, "light"))).toMatchObject({ "--color-primary": PLUM, "--color-primary-foreground": "#FFFFFF" });
  });

  test("Material roles: primary from the shared tokens, containers from the scheme, the indicator stays neutral", () => {
    const scheme = { secondaryContainer: "#EEDDEE", onSecondaryContainer: "#221122" };
    const roles = brandRoles(PLUM, "light", (role) => scheme[role]);
    expect(roles).toEqual({
      primary: PLUM,
      onPrimary: "#FFFFFF",
      secondaryContainer: "#EEDDEE",
      onSecondaryContainer: "#221122",
    });
    const dark = brandRoles("#111111", "dark", (role) => scheme[role]);
    expect(contrastRatio(dark.primary!, "#000000")).toBeGreaterThanOrEqual(4.5);
  });

  test("a palette is built once per brand", () => {
    let builds = 0;
    const palette = memoByBrand((brand) => ({ brand, build: ++builds }));
    expect(palette(null)).toBe(palette(null));
    expect(palette(PLUM)).toBe(palette(PLUM));
    expect(palette(GREEN).brand).toBe(GREEN);
    expect(builds).toBe(3);
  });
});
