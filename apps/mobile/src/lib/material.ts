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

/** The default brand colour: the Android palette is generated from it unless the community has its own. */
export const SEED = "#3354E8";

/** Elsewhere there is no Material palette. */
export const m3PalettesFor = (_brand: string | null): { light: M3; dark: M3 } | null => null;

/** Android: the design tokens as Material 3 roles (material.android.ts). Nothing elsewhere. */
export function applyMaterialTheme(_brand: string | null) {}
