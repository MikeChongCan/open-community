import { getMaterialColors, type MaterialColors } from "@expo/ui/jetpack-compose";
import { Uniwind } from "uniwind";
import type { M3 } from "./material";

export type { M3 } from "./material";

export const SEED = "#3354E8";

/** #RRGGBBAA from Compose; React Native styles and Uniwind variables take #RRGGBB when opaque. */
const hex = (c: string) => (c.length === 9 && c.toUpperCase().endsWith("FF") ? c.slice(0, 7) : c);

/**
 * The brand's Material 3 scheme (SchemeTonalSpot, as Material You builds it) for light and dark: tonal surfaces and
 * containers from the seed, with the brand blue kept as `primary` so links and buttons stay on brand.
 */
function palette(scheme: "light" | "dark"): M3 {
  const m = getMaterialColors({ scheme, seedColor: SEED }) as MaterialColors;
  const pick = (k: keyof MaterialColors) => hex(m[k]);
  const brand = scheme === "light" ? { primary: "#3354E8", onPrimary: "#FFFFFF" } : { primary: pick("primary"), onPrimary: pick("onPrimary") };
  return {
    ...brand,
    primaryContainer: pick("primaryContainer"),
    onPrimaryContainer: pick("onPrimaryContainer"),
    secondaryContainer: pick("secondaryContainer"),
    onSecondaryContainer: pick("onSecondaryContainer"),
    surface: pick("surface"),
    onSurface: pick("onSurface"),
    onSurfaceVariant: pick("onSurfaceVariant"),
    surfaceContainerLowest: pick("surfaceContainerLowest"),
    surfaceContainerLow: pick("surfaceContainerLow"),
    surfaceContainer: pick("surfaceContainer"),
    surfaceContainerHigh: pick("surfaceContainerHigh"),
    surfaceContainerHighest: pick("surfaceContainerHighest"),
    inverseSurface: pick("inverseSurface"),
    inverseOnSurface: pick("inverseOnSurface"),
    inversePrimary: pick("inversePrimary"),
    outline: pick("outline"),
    outlineVariant: pick("outlineVariant"),
    error: pick("error"),
    onError: pick("onError"),
    errorContainer: pick("errorContainer"),
    onErrorContainer: pick("onErrorContainer"),
    scrim: pick("scrim"),
  };
}

export const m3Palettes = { light: palette("light"), dark: palette("dark") };

/**
 * The design tokens (global.css) as Material 3 roles, so every className-styled screen draws on M3 surfaces:
 * background = surface, cards = surfaceContainerLow, muted fills = surfaceContainerHigh, accent = secondaryContainer.
 * Called by the root layout after global.css has loaded (loading it resets Uniwind's variables).
 */
export function applyMaterialTheme() {
  for (const theme of ["light", "dark"] as const) {
    const p = m3Palettes[theme];
    Uniwind.updateCSSVariables(theme, {
      "--color-background": p.surface,
      "--color-foreground": p.onSurface,
      "--color-card": p.surfaceContainerLow,
      "--color-muted": p.surfaceContainerHigh,
      "--color-muted-foreground": p.onSurfaceVariant,
      "--color-sidebar": p.surfaceContainer,
      "--color-border": p.outlineVariant,
      "--color-input": p.outlineVariant,
      "--color-primary": p.primary,
      "--color-primary-foreground": p.onPrimary,
      "--color-accent": p.secondaryContainer,
      "--color-accent-foreground": p.onSecondaryContainer,
      "--color-destructive": p.error,
    });
  }
}
