import { DarkTheme, DefaultTheme, type Theme } from "expo-router";
import { PlatformColor, type ColorValue } from "react-native";
import { useUniwind } from "uniwind";
import { useM3, useTokens } from "./theme";

const NAMES = [
  "label",
  "secondaryLabel",
  "tertiaryLabel",
  "placeholderText",
  "systemBackground",
  "secondarySystemBackground",
  "systemGroupedBackground",
  "secondarySystemGroupedBackground",
  "separator",
  "systemFill",
  "secondarySystemFill",
  "tertiarySystemFill",
  "systemRed",
  "systemGreen",
  "systemOrange",
  "systemBlue",
  "systemPurple",
  "systemIndigo",
  "systemGray",
] as const;
type Name = (typeof NAMES)[number];
export type SystemColors = Record<
  | Name
  | "destructive"
  | "tint"
  | "onPrimary"
  | "hairline"
  | "surfaceSecondary"
  | "excerpt"
  | "hereBg"
  | "hereFg"
  | "selectedBg"
  | "selectedFg"
  | "chipBorder"
  | "headerButtonBg"
  | "headerButtonFg"
  | "headerButtonBorder"
  | "sheetBg"
  | "sheetFieldBg"
  | "disabledFill"
  | "disabledText"
  | "composerDisabledBg"
  | "composerDisabledGlyph"
  | "dateTileBg"
  | "capsuleBorder",
  ColorValue
>;
const iosColors =
  process.env.EXPO_OS === "ios"
    ? { ...(Object.fromEntries(NAMES.map((n) => [n, PlatformColor(n)])) as Record<Name, ColorValue>), destructive: PlatformColor("systemRed") }
    : null;

/** The system's fixed hues for icon tiles and status colors off iOS (the same in light and dark, as on iOS). */
const HUES = {
  systemGreen: "#34C759",
  systemOrange: "#FF9500",
  systemBlue: "#007AFF",
  systemPurple: "#AF52DE",
  systemIndigo: "#5856D6",
  systemGray: "#8E8E93",
};

/**
 * System semantic colors on iOS (PlatformColor: they follow light/dark and high contrast); the existing theme tokens
 * elsewhere. Brand color is the app tint. PlatformColor cannot go in className: pass these through `style`.
 */
export function useColors(): SystemColors {
  const t = useTokens();
  const m = useM3();
  const dark = useUniwind().theme === "dark";
  const shared = {
    // The community's brand is light in dark mode: what sits on the tint follows the token, never plain white.
    onPrimary: m ? m.onPrimary : t.primaryForeground,
    hairline: dark ? "#2C2C2E" : "#E5E5EA",
    surfaceSecondary: dark ? "#1C1C1E" : "#F2F2F7",
    excerpt: m ? (dark ? "#C4C7CE" : "#44474E") : (dark ? "rgba(235, 235, 245, 0.8)" : "rgba(60, 60, 67, 0.85)"),
    // Where you are (the hub pill, your row, the next lesson) is the brand's tint; a chosen filter stays neutral.
    hereBg: t.accent,
    hereFg: t.accentForeground,
    selectedBg: t.selectedBg,
    selectedFg: t.selectedFg,
    chipBorder: m ? m.outlineVariant : (dark ? "#48484A" : "#D1D1D6"),
    headerButtonBg: dark ? "#1C1C1E" : "#FFFFFF",
    headerButtonFg: dark ? "#FFFFFF" : "#111113",
    headerButtonBorder: dark ? "transparent" : "#D1D1D6",
    sheetBg: m ? m.surfaceContainerLow : (dark ? "#1C1C1E" : "#FFFFFF"),
    sheetFieldBg: dark ? "#2C2C2E" : "#F2F2F7",
    disabledFill: dark ? "#2C2C2E" : "#F2F2F7",
    disabledText: "#8E8E93",
    composerDisabledBg: dark ? "rgba(120, 120, 128, 0.24)" : "rgba(120, 120, 128, 0.12)",
    composerDisabledGlyph: dark ? "#636366" : "#8E8E93",
    dateTileBg: m ? m.surfaceContainer : (dark ? "#1C1C1E" : "#F2F2F7"),
    capsuleBorder: dark ? "#3A3A3C" : "#C7C7CC",
  };
  if (iosColors) {
    return {
      ...iosColors,
      ...shared,
      // Concrete contrast-safe label, secondaryLabel, and backgrounds on iOS so dark mode & UINavigationBar titleView
      // always follow the app theme (PlatformColor("label") can stay black inside RNSScreenStackHeaderSubview).
      label: dark ? "#FFFFFF" : "#000000",
      systemBackground: dark ? "#000000" : "#FFFFFF",
      secondarySystemBackground: dark ? "#1C1C1E" : "#F2F2F7",
      secondaryLabel: t.mutedForeground,
      placeholderText: t.mutedForeground,
      separator: dark ? "#2C2C2E" : "#E5E5EA",
      tint: t.primary,
    };
  }
  // Android: Material 3 roles on flat systemBackground canvas with brand blue tint.
  if (m) {
    return {
      label: m.onSurface,
      secondaryLabel: m.onSurfaceVariant,
      tertiaryLabel: dark ? "#636366" : "#8E8E93",
      placeholderText: m.onSurfaceVariant,
      systemBackground: m.surface,
      secondarySystemBackground: shared.surfaceSecondary,
      systemGroupedBackground: m.surface,
      secondarySystemGroupedBackground: dark ? "#1C1C1E" : m.surfaceContainerLow,
      separator: shared.hairline,
      systemFill: dark ? "#2C2C2E" : "#E5E5EA",
      secondarySystemFill: shared.surfaceSecondary,
      tertiarySystemFill: shared.surfaceSecondary,
      systemRed: m.error,
      destructive: m.error,
      ...HUES,
      ...shared,
      tint: m.primary,
    };
  }
  return {
    label: t.foreground,
    secondaryLabel: t.mutedForeground,
    tertiaryLabel: dark ? "#636366" : "#8E8E93",
    placeholderText: t.mutedForeground,
    systemBackground: t.background,
    secondarySystemBackground: t.surfaceSecondary,
    systemGroupedBackground: t.background,
    secondarySystemGroupedBackground: t.card,
    separator: t.hairline,
    systemFill: dark ? "#2C2C2E" : "#E5E5EA",
    secondarySystemFill: t.surfaceSecondary,
    tertiarySystemFill: t.surfaceSecondary,
    systemRed: t.destructive,
    destructive: t.destructive,
    ...HUES,
    ...shared,
    tint: t.primary,
  };
}

/**
 * Plain color strings for navigator and toolbar options (screenOptions, Stack.Screen options): react-native-screens
 * does not resolve PlatformColor there and falls back to white / black. iOS gets the system hexes for the current
 * light / dark theme; elsewhere the theme tokens.
 */
export function useNavColors(): { background: string; groupedBackground: string; sheetBackground: string; label: string } {
  const t = useTokens();
  const { theme } = useUniwind();
  const dark = theme === "dark";
  if (process.env.EXPO_OS === "ios") {
    return {
      background: dark ? "#000000" : "#FFFFFF",
      groupedBackground: dark ? "#000000" : "#F2F2F7",
      sheetBackground: dark ? "#1C1C1E" : "#FFFFFF",
      label: dark ? "#FFFFFF" : "#000000",
    };
  }
  return {
    background: t.background,
    groupedBackground: t.sidebar,
    sheetBackground: dark ? "#1C1C1E" : "#FFFFFF",
    label: t.foreground,
  };
}

/**
 * Unified 44 pt circular header-button surface across every screen:
 * - Light: white fill, 0.5 pt #D1D1D6 border, (0, 1, 3) 8% black shadow.
 * - Dark: #1C1C1E fill with no ring and no shadow.
 */
export function useHeaderButtonSurface() {
  const c = useColors();
  const dark = useUniwind().theme === "dark";
  return {
    dark,
    backgroundColor: c.headerButtonBg as string,
    glyphColor: c.headerButtonFg,
    borderWidth: dark ? 0 : 0.5,
    borderColor: c.headerButtonBorder as string,
    boxShadow: dark ? undefined : "0 1px 3px rgba(0, 0, 0, 0.08)",
  };
}

/**
 * The navigators' theme. Without one they take the light default, which also forces the iOS bar (the system back button
 * and its glass) into light appearance in dark mode.
 */
export function useNavTheme(): Theme {
  const t = useTokens();
  const nav = useNavColors();
  const base = useUniwind().theme === "dark" ? DarkTheme : DefaultTheme;
  return { ...base, colors: { primary: t.primary, background: nav.background, card: nav.background, text: nav.label, border: t.hairline, notification: t.destructive } };
}

/** Stack.Screen options for a flat systemBackground page (light #FFFFFF, dark #000000) with explicit title colours. */
export function useGroupedHeader(): {
  headerStyle?: { backgroundColor: string };
  headerTintColor?: string;
  headerTitleStyle?: { color: string };
  headerLargeTitleStyle?: { color: string };
} {
  const nav = useNavColors();
  return process.env.EXPO_OS === "ios"
    ? {
        headerStyle: { backgroundColor: nav.background },
        headerTintColor: nav.label,
        headerTitleStyle: { color: nav.label },
        headerLargeTitleStyle: { color: nav.label },
      }
    : {};
}

/**
 * Stack.Screen options for an iOS page sheet (presentation "modal"): the sheet's own surface is the elevated system
 * background (#1C1C1E in dark), so the bar takes it too rather than the stack's pure black; `grouped` for a body on the
 * grouped background. Nothing elsewhere.
 */
export function useSheetHeader(grouped = false): { headerStyle?: { backgroundColor: string } } {
  const { theme } = useUniwind();
  return process.env.EXPO_OS === "ios" ? { headerStyle: { backgroundColor: theme === "dark" ? "#1C1C1E" : grouped ? "#F2F2F7" : "#FFFFFF" } } : {};
}
