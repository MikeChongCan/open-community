import { useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { Uniwind, useUniwind } from "uniwind";
import { brandVariables, createBrandStore, memoByBrand, withBrand, type Brand } from "./brand";
import { applyMaterialTheme, m3PalettesFor, SEED, type M3 } from "./material";
import { getPref, setPref } from "./prefs";
import { t } from "@lingui/core/macro";

/**
 * Design system v0.4 for places class names cannot reach (navigator options, icons, placeholders). Same values as
 * `global.css` and the web's styles.css. `primary`, `primaryForeground`, `accent` and `accentForeground` are the
 * default brand's: a community's own colour replaces them (`brandStore`).
 */
const light = {
  background: "#FFFFFF",
  foreground: "#111113",
  card: "#FFFFFF",
  surfaceSecondary: "#F2F2F7",
  mutedForeground: "#6C6C70",
  sidebar: "#F2F2F7",
  border: "#E5E5EA",
  hairline: "#E5E5EA",
  selectedBg: "#E5E5EA",
  selectedFg: "#111113",
  primary: "#3354E8",
  primaryForeground: "#FFFFFF",
  accent: "#E8EDFF",
  accentForeground: "#2440B8",
  destructive: "#C62828",
};
const dark: typeof light = {
  background: "#000000",
  foreground: "#FFFFFF",
  card: "#1C1C1E",
  surfaceSecondary: "#1C1C1E",
  mutedForeground: "#A1A1A6",
  sidebar: "#1C1C1E",
  border: "#2C2C2E",
  hairline: "#2C2C2E",
  selectedBg: "#3A3A3C",
  selectedFg: "#FFFFFF",
  primary: "#6F86F5",
  primaryForeground: "#0D1030",
  accent: "#1E2546",
  accentForeground: "#B9C6FA",
  destructive: "#FF453A",
};

/** Android: flat systemBackground canvas with brand accent and Material 3 tonal containers. */
function fromM3(p: M3, isDark: boolean): typeof light {
  return {
    background: isDark ? "#000000" : "#FFFFFF",
    foreground: isDark ? "#FFFFFF" : "#111113",
    card: isDark ? "#1C1C1E" : p.surfaceContainerLow,
    surfaceSecondary: isDark ? "#1C1C1E" : "#F2F2F7",
    mutedForeground: isDark ? "#A0A4AA" : "#5F6368",
    sidebar: isDark ? "#1E1F22" : p.surfaceContainer,
    border: isDark ? "#2C2C2E" : "#E5E5EA",
    hairline: isDark ? "#2C2C2E" : "#E5E5EA",
    selectedBg: isDark ? "#3A3A3C" : "#E5E5EA",
    selectedFg: isDark ? "#FFFFFF" : "#111113",
    primary: p.primary,
    primaryForeground: p.onPrimary,
    accent: p.secondaryContainer,
    accentForeground: p.onSecondaryContainer,
    destructive: p.error,
  };
}

const tokensFor = memoByBrand((brand) => {
  const m3 = m3PalettesFor(brand);
  return {
    light: m3 ? fromM3(m3.light, false) : withBrand(light, brand, "light"),
    dark: m3 ? fromM3(m3.dark, true) : withBrand(dark, brand, "dark"),
  };
});

/** The brand's class-name variables, in both themes (Android: the whole Material 3 mapping). */
function paint(brand: Brand) {
  if (m3PalettesFor(brand)) return applyMaterialTheme(brand);
  const tokens = tokensFor(brand);
  for (const theme of ["light", "dark"] as const) Uniwind.updateCSSVariables(theme, brandVariables(tokens[theme]));
}

/** The active community's brand colour. The root layout feeds it; everything that shows the brand reads it. */
export const brandStore = createBrandStore({ load: () => getPref("brand"), save: (text) => void setPref("brand", text), paint });

const useBrand = () => useSyncExternalStore(brandStore.subscribe, brandStore.get, brandStore.get);

/** The tokens of the theme in use (the member's choice, or the system's), in the community's brand. */
export function useTokens() {
  const isDark = useUniwind().theme === "dark";
  return tokensFor(useBrand())[isDark ? "dark" : "light"];
}

/** Android: the Material 3 palette of the theme in use, or of `scheme` for a screen that is always one; null elsewhere. */
export function useM3(scheme?: "light" | "dark") {
  const active = useUniwind().theme === "dark" ? "dark" : "light";
  return m3PalettesFor(useBrand())?.[scheme ?? active] ?? null;
}

/** The seed of an @expo/ui Compose Host, so its controls share the brand's scheme with the React Native surfaces. */
export const useSeedColor = () => useBrand() ?? SEED;

/** Appearance: follow the system, or always light or dark. Kept on this device. */
export type ThemeChoice = "system" | "light" | "dark";
export const THEME_LABELS: Record<ThemeChoice, string> = {
  get system() {
    return t`Use system setting`;
  },
  get light() {
    return t`Light`;
  },
  get dark() {
    return t`Dark`;
  },
};

export async function loadTheme() {
  const saved = await getPref("theme");
  if (saved === "light" || saved === "dark") {
    // Uniwind.setTheme also sets Appearance's color scheme, so PlatformColor and native controls follow.
    Uniwind.setTheme(saved);
  }
}

export function setThemeChoice(choice: ThemeChoice) {
  // Uniwind.setTheme also sets Appearance's color scheme ("unspecified" for system), so PlatformColor follows.
  Uniwind.setTheme(choice);
  void setPref("theme", choice);
}

/**
 * Serif headings (v0.4: Newsreader + Noto Serif SC on the web). Native apps use the system serif with CJK coverage
 * instead of bundling the fonts: Songti SC on iOS. Android is Material 3 (the top app bar is already system sans), so
 * it has no serif: `undefined` falls back to Roboto and the system CJK font, the M3 type scale.
 */
export const serif: string | undefined = Platform.select({ ios: "Songti SC", android: undefined, default: "Newsreader, 'Noto Serif SC', Georgia, serif" });

/** The choice in effect: following the system, or a fixed light or dark theme. */
export function useThemeChoice(): ThemeChoice {
  const { theme, hasAdaptiveThemes } = useUniwind();
  return hasAdaptiveThemes ? "system" : theme === "dark" ? "dark" : "light";
}

/**
 * The colorScheme for an @expo/ui SwiftUI Host: undefined while following the system (a fixed preferredColorScheme
 * inside a hosting controller propagates to the window and would pin it), else the member's fixed choice.
 */
export function useHostColorScheme(): "light" | "dark" | undefined {
  const { theme, hasAdaptiveThemes } = useUniwind();
  if (hasAdaptiveThemes) return undefined;
  return theme === "dark" ? "dark" : "light";
}
