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
  "tertiarySystemGroupedBackground",
  "separator",
  "systemFill",
  "secondarySystemFill",
  "tertiarySystemFill",
  "systemRed",
  "systemGreen",
  "systemOrange",
  "systemYellow",
  "systemBlue",
  "systemPurple",
  "systemPink",
  "systemTeal",
  "systemIndigo",
  "systemGray",
] as const;
type Name = (typeof NAMES)[number];
export type SystemColors = Record<Name | "destructive" | "tint", ColorValue>;

const iosColors =
  process.env.EXPO_OS === "ios"
    ? { ...(Object.fromEntries(NAMES.map((n) => [n, PlatformColor(n)])) as Record<Name, ColorValue>), destructive: PlatformColor("systemRed") }
    : null;

/** The system's fixed hues for icon tiles and status colors off iOS (the same in light and dark, as on iOS). */
const HUES = {
  systemGreen: "#34C759",
  systemOrange: "#FF9500",
  systemYellow: "#FFCC00",
  systemBlue: "#007AFF",
  systemPurple: "#AF52DE",
  systemPink: "#FF2D55",
  systemTeal: "#30B0C7",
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
  if (iosColors) return { ...iosColors, tint: t.primary };
  // Android: Material 3 roles (outline-variant dividers, tonal surface containers, the error role).
  if (m) {
    return {
      label: m.onSurface,
      secondaryLabel: m.onSurfaceVariant,
      tertiaryLabel: m.onSurfaceVariant,
      placeholderText: m.onSurfaceVariant,
      systemBackground: m.surface,
      secondarySystemBackground: m.surfaceContainer,
      systemGroupedBackground: m.surface,
      secondarySystemGroupedBackground: m.surfaceContainerLow,
      tertiarySystemGroupedBackground: m.surfaceContainer,
      separator: m.outlineVariant,
      systemFill: m.surfaceContainerHighest,
      secondarySystemFill: m.surfaceContainerHigh,
      tertiarySystemFill: m.surfaceContainerHigh,
      systemRed: m.error,
      destructive: m.error,
      ...HUES,
      tint: m.primary,
    };
  }
  return {
    label: t.foreground,
    secondaryLabel: t.mutedForeground,
    tertiaryLabel: t.mutedForeground,
    placeholderText: "#8f8a80",
    systemBackground: t.background,
    secondarySystemBackground: t.muted,
    systemGroupedBackground: t.sidebar,
    secondarySystemGroupedBackground: t.background,
    tertiarySystemGroupedBackground: t.sidebar,
    separator: t.border,
    systemFill: t.muted,
    secondarySystemFill: t.muted,
    tertiarySystemFill: t.muted,
    systemRed: t.destructive,
    destructive: t.destructive,
    ...HUES,
    tint: t.primary,
  };
}

/**
 * Plain color strings for navigator and toolbar options (screenOptions, Stack.Screen options): react-native-screens
 * does not resolve PlatformColor there and falls back to white / black. iOS gets the system hexes for the current
 * light / dark theme; elsewhere the theme tokens.
 */
export function useNavColors(): { background: string; groupedBackground: string; label: string } {
  const t = useTokens();
  const { theme } = useUniwind();
  if (process.env.EXPO_OS === "ios") {
    const dark = theme === "dark";
    return { background: dark ? "#000000" : "#FFFFFF", groupedBackground: dark ? "#000000" : "#F2F2F7", label: dark ? "#FFFFFF" : "#000000" };
  }
  return { background: t.background, groupedBackground: t.sidebar, label: t.foreground };
}

/** Stack.Screen options for an iOS page on systemGroupedBackground: the bar in the same grey. Nothing elsewhere. */
export function useGroupedHeader(): { headerStyle?: { backgroundColor: string } } {
  const nav = useNavColors();
  return process.env.EXPO_OS === "ios" ? { headerStyle: { backgroundColor: nav.groupedBackground } } : {};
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
