import { getMaterialColors, type MaterialColors } from "@expo/ui/jetpack-compose";
import { Uniwind } from "uniwind";
import { brandRoles, memoByBrand, type Brand } from "./brand";
import type { M3 } from "./material";

export type { M3 } from "./material";

export const SEED = "#3354E8";

/** #RRGGBBAA from Compose; React Native styles and Uniwind variables take #RRGGBB when opaque. */
const hex = (c: string) => (c.length === 9 && c.toUpperCase().endsWith("FF") ? c.slice(0, 7) : c);

/**
 * A brand's Material 3 scheme (SchemeTonalSpot, as Material You builds it) for light or dark: tonal surfaces and
 * containers from the seed, with the brand kept as `primary` so links and buttons stay on brand. The literals below are
 * the default brand's; `brandRoles` replaces the tinted ones for a community's own colour.
 */
function palette(scheme: "light" | "dark", custom: Brand): M3 {
  const m = getMaterialColors({ scheme, seedColor: custom ?? SEED }) as MaterialColors;
  const pick = (k: keyof MaterialColors) => hex(m[k]);
  const brand =
    scheme === "light"
      ? { primary: "#3354E8", onPrimary: "#FFFFFF" }
      : { primary: "#6F86F5", onPrimary: "#0D1030" };
  return {
    ...brand,
    primaryContainer: pick("primaryContainer"),
    onPrimaryContainer: pick("onPrimaryContainer"),
    secondaryContainer: scheme === "dark" ? "#3A3F5C" : "#E3E6F8",
    onSecondaryContainer: scheme === "dark" ? "#E3E6F8" : "#151A36",
    surface: scheme === "dark" ? "#000000" : "#FFFFFF",
    onSurface: scheme === "dark" ? "#FFFFFF" : "#111113",
    onSurfaceVariant: scheme === "dark" ? "#A0A4AA" : "#5F6368",
    surfaceContainerLowest: pick("surfaceContainerLowest"),
    surfaceContainerLow: scheme === "dark" ? "#1C1C1E" : pick("surfaceContainerLow"),
    surfaceContainer: scheme === "dark" ? "#1E1F22" : "#F3F3F6",
    surfaceContainerHigh: scheme === "dark" ? "#2A2B30" : "#ECEDF0",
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
    ...brandRoles(custom, scheme, pick),
  };
}

export const m3PalettesFor = memoByBrand((brand) => ({ light: palette("light", brand), dark: palette("dark", brand) }));

/**
 * The design tokens (global.css) as Material 3 roles, so every className-styled screen draws on M3 surfaces:
 * background = surface, cards = surfaceContainerLow, muted fills = surfaceContainerHigh, accent = secondaryContainer.
 * Called by the root layout after global.css has loaded (loading it resets Uniwind's variables), and by the brand
 * store when the community's colour changes.
 */
export function applyMaterialTheme(brand: Brand) {
  const palettes = m3PalettesFor(brand);
  for (const theme of ["light", "dark"] as const) {
    const p = palettes[theme];
    const isDark = theme === "dark";
    Uniwind.updateCSSVariables(theme, {
      "--color-background": p.surface,
      "--color-foreground": p.onSurface,
      "--color-card": isDark ? "#1C1C1E" : p.surfaceContainerLow,
      "--color-surface-secondary": isDark ? "#1C1C1E" : "#F2F2F7",
      "--color-muted": isDark ? "#1C1C1E" : "#F2F2F7",
      "--color-muted-foreground": p.onSurfaceVariant,
      "--color-sidebar": isDark ? "#1C1C1E" : p.surfaceContainer,
      "--color-border": isDark ? "#2C2C2E" : "#E5E5EA",
      "--color-hairline": isDark ? "#2C2C2E" : "#E5E5EA",
      "--color-input": isDark ? "#3A3A3C" : "#C7C7CC",
      "--color-primary": p.primary,
      "--color-primary-foreground": p.onPrimary,
      "--color-accent": p.secondaryContainer,
      "--color-accent-foreground": p.onSecondaryContainer,
      "--color-destructive": p.error,
    });
  }
}
