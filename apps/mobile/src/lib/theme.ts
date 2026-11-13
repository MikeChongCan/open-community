import { Platform } from "react-native";
import { Uniwind, useUniwind } from "uniwind";
import { m3Palettes } from "./material";
import { getPref, setPref } from "./prefs";

/**
 * Design system v0.4 for places class names cannot reach (navigator options, icons, placeholders). Same values as
 * `global.css` and the web's styles.css.
 */
const light = {
  background: "#FFFFFF",
  foreground: "#1B1A17",
  muted: "#F3F1EC",
  mutedForeground: "#66625A",
  sidebar: "#F8F6F2",
  border: "#E8E5DE",
  primary: "#3354E8",
  destructive: "#C62828",
};
const dark: typeof light = {
  background: "#111216",
  foreground: "#ECECF0",
  muted: "#22232A",
  mutedForeground: "#9A9CAB",
  sidebar: "#17181D",
  border: "#2A2B33",
  primary: "#6F86F5",
  destructive: "#F07167",
};

/** Android: the tokens as Material 3 roles of the brand's scheme (lib/material.android.ts); the same names. */
const m3Tokens = m3Palettes && {
  light: fromM3(m3Palettes.light),
  dark: fromM3(m3Palettes.dark),
};
function fromM3(p: NonNullable<typeof m3Palettes>["light"]): typeof light {
  return {
    background: p.surface,
    foreground: p.onSurface,
    muted: p.surfaceContainerHigh,
    mutedForeground: p.onSurfaceVariant,
    sidebar: p.surfaceContainer,
    border: p.outlineVariant,
    primary: p.primary,
    destructive: p.error,
  };
}

/** The tokens of the theme in use (the member's choice, or the system's). */
export function useTokens() {
  const isDark = useUniwind().theme === "dark";
  if (m3Tokens) return isDark ? m3Tokens.dark : m3Tokens.light;
  return isDark ? dark : light;
}

/** Android: the full Material 3 palette of the theme in use; null elsewhere. */
export function useM3() {
  const isDark = useUniwind().theme === "dark";
  return m3Palettes ? (isDark ? m3Palettes.dark : m3Palettes.light) : null;
}

/** 外观: follow the system, or always light or dark. Kept on this device. */
export type ThemeChoice = "system" | "light" | "dark";
export const THEME_LABELS: Record<ThemeChoice, string> = { system: "跟随系统", light: "浅色", dark: "深色" };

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
