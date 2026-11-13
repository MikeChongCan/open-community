import type { ColorValue } from "react-native";

/**
 * The Material 3 palette (Android only, material.android.ts). The palette's roles are the ones Compose uses, so React
 * Native surfaces and @expo/ui Compose controls share one color scheme.
 */
export type M3 = {
  primary: string;
  onPrimary: string;
  primaryContainer: string;
  onPrimaryContainer: string;
  secondaryContainer: string;
  onSecondaryContainer: string;
  surface: string;
  onSurface: string;
  onSurfaceVariant: string;
  surfaceContainerLowest: string;
  surfaceContainerLow: string;
  surfaceContainer: string;
  surfaceContainerHigh: string;
  surfaceContainerHighest: string;
  inverseSurface: string;
  inverseOnSurface: string;
  inversePrimary: string;
  outline: string;
  outlineVariant: string;
  error: string;
  onError: string;
  errorContainer: string;
  onErrorContainer: string;
  scrim: string;
};

/** The brand color the Android palette is generated from (design v0.4 primary). */
export const SEED: ColorValue = "#3354E8";

/** Elsewhere there is no Material palette. */
export const m3Palettes: { light: M3; dark: M3 } | null = null;

/** Android: the design tokens as Material 3 roles (material.android.ts). Nothing elsewhere. */
export function applyMaterialTheme() {}
