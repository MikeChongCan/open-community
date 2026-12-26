import { brandTokens, HEX_COLOR, type BrandTokens } from "@terminus/client";
import type { M3 } from "./material";

/**
 * The community's brand colour, free of React Native so it can be tested. `lib/theme.ts` owns the app's one store and
 * paints what it holds.
 */

/** A community's "#RRGGBB" (`brandTokens` makes it readable), or null: the product default, with its own hand-picked values. */
export type Brand = string | null;
type Scheme = "light" | "dark";

export const parseBrand = (color: string | null | undefined): Brand => (color && HEX_COLOR.test(color) ? color.toUpperCase() : null);

/** What this device remembers: the community last worked in, and each community's colour (default ones left out). */
type Saved = { community: string | null; colors: Record<string, string> };

function parseSaved(text: string | null): Saved {
  try {
    const raw = JSON.parse(text ?? "null") as { community?: unknown; colors?: unknown } | null;
    const colors: Saved["colors"] = {};
    for (const [community, color] of Object.entries(raw?.colors ?? {})) {
      const brand = typeof color === "string" ? parseBrand(color) : null;
      if (brand) colors[community] = brand;
    }
    return { community: typeof raw?.community === "string" ? raw.community : null, colors };
  } catch {
    return { community: null, colors: {} };
  }
}

export function createBrandStore({ load, save, paint }: { load: () => Promise<string | null>; save: (text: string) => void; paint: (brand: Brand) => void }) {
  let saved: Saved = { community: null, colors: {} };
  let current: Brand = null;
  const listeners = new Set<() => void>();
  const apply = (brand: Brand) => {
    if (brand === current) return;
    current = brand;
    paint(brand);
    listeners.forEach((listener) => listener());
  };
  const remember = (next: Saved) => {
    const text = JSON.stringify(next);
    if (text === JSON.stringify(saved)) return;
    saved = next;
    save(text);
  };
  return {
    get: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Cold start, before the first screen: the last community's colour, so it does not start on the default. */
    async restore() {
      saved = parseSaved(await load());
      apply((saved.community && saved.colors[saved.community]) || null);
    },
    /** The session works in `community`. `color` is its about data: null for the default, undefined until it arrives. */
    show(community: string, color: string | null | undefined) {
      const brand = color === undefined ? (saved.colors[community] ?? null) : parseBrand(color);
      const colors = { ...saved.colors };
      if (brand) colors[community] = brand;
      else delete colors[community];
      remember({ community, colors });
      apply(brand);
    },
    /** Signed out: the default, also on the next cold start. */
    reset() {
      remember({ ...saved, community: null });
      apply(null);
    },
  };
}

export function memoByBrand<T>(build: (brand: Brand) => T): (brand: Brand) => T {
  const built = new Map<Brand, T>();
  return (brand) => {
    if (!built.has(brand)) built.set(brand, build(brand));
    return built.get(brand)!;
  };
}

/** `tokens` with the four that follow the brand replaced; the default changes nothing. */
export const withBrand = <T extends Partial<BrandTokens>>(tokens: T, brand: Brand, scheme: Scheme): T => (brand ? { ...tokens, ...brandTokens(brand, scheme) } : tokens);

/** The same four as the class-name variables. The apps mark the current place with `accent`, so `here` is not one. */
export const brandVariables = (t: Omit<BrandTokens, "here">) => ({
  "--color-primary": t.primary,
  "--color-primary-foreground": t.primaryForeground,
  "--color-accent": t.accent,
  "--color-accent-foreground": t.accentForeground,
});

/**
 * The Material 3 roles a custom brand takes over the default palette's: primary from the shared tokens, and the
 * hand-picked container tints from the brand's own scheme. Neutrals stay; the secondary container is also the accent that
 * marks where you are (the navigation bar's indicator, the hub pill).
 */
export function brandRoles(brand: Brand, scheme: Scheme, pick: (role: "secondaryContainer" | "onSecondaryContainer") => string): Partial<M3> {
  if (!brand) return {};
  const { primary, primaryForeground } = brandTokens(brand, scheme);
  return {
    primary,
    onPrimary: primaryForeground,
    secondaryContainer: pick("secondaryContainer"),
    onSecondaryContainer: pick("onSecondaryContainer"),
  };
}
