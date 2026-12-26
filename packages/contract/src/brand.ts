/**
 * Brand colour rules shared by the API (validation), the admin settings page (live check), mobile and server-rendered
 * pages and emails. A community's brand colour sits behind white button text and is itself link and label text on the
 * light surfaces, so it must reach WCAG AA (4.5:1) on all of them. The page and the sidebar are off-white, so passing on
 * white is not enough.
 */
export const DEFAULT_BRAND_COLOR = "#3354E8";
export const MIN_BRAND_CONTRAST = 4.5;
export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

const channel = (v: number) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/** WCAG relative luminance of a #RRGGBB colour. */
export function luminance(hex: string) {
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

/** WCAG contrast ratio between two #RRGGBB colours (1 to 21). */
export function contrastRatio(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The fixed light surfaces brand-coloured text sits on, on web, mobile and in email: cards, the page, muted fills and the
 * sidebar.
 */
const LIGHT_SURFACES = ["#FFFFFF", "#F5F6F7", "#F2F2F7", "#EEF0F3", "#EBEEF2"];

/** The colour's lowest contrast on the light surfaces it is written on (and so also with white text on it, or better). */
export const brandContrast = (hex: string) => Math.min(...LIGHT_SURFACES.map((surface) => contrastRatio(hex, surface)));

/** Whether a colour may be chosen as it is: readable as text on every light surface and behind white button text. */
export const brandColorReadable = (hex: string) => HEX_COLOR.test(hex) && brandContrast(hex) >= MIN_BRAND_CONTRAST;

/** The colours that follow the community's brand. Everything else in the design system is fixed. */
export type BrandTokens = {
  primary: string;
  primaryForeground: string;
  accent: string;
  accentForeground: string;
  /** The fill of "you are here" (the current navigation item). Stronger than `accent`; its text is `accentForeground`. */
  here: string;
};

const DARK_PRIMARY_FOREGROUND = "#0D1030";
/** The web's page and sidebar, where the current item sits (in dark the two are one colour). */
const HERE_SURFACES = { light: ["#F5F6F7", "#EBEEF2"], dark: ["#0F1115"] };
/** How far the current item's fill stands off those: clearly past the grey of a chosen filter beside it. */
export const HERE_CONTRAST = { light: 1.25, dark: 1.55 };
/** The lightest fixed dark surfaces that brand-coloured text sits on: the web's muted fill and popover. */
const DARK_SURFACES = ["#262932", "#20232B"];

/** A #RRGGBB colour as [lightness, a, b] in OKLab. */
export const toOklab = (hex: string) => {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [channel((n >> 16) & 255), channel((n >> 8) & 255), channel(n & 255)];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s] as const;
};

/** OKLab back to #RRGGBB; what the screen cannot show is clipped to it. */
export const oklabToHex = ([L, a, b]: readonly [number, number, number]) => {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  const byte = (v: number) => Math.round(Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)) * 255);
  return `#${linear.map((v) => byte(v).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
};

/** CSS `color-mix(in oklab, color share%, base)`, for places without CSS. */
export function mixOklab(color: string, share: number, base: string) {
  const [x, y] = [toOklab(color), toOklab(base)];
  const at = (i: 0 | 1 | 2) => x[i] * share + y[i] * (1 - share);
  return oklabToHex([at(0), at(1), at(2)]);
}

/** The first mix that reaches the contrast on every surface, moving toward the base in small steps. */
function readableMix(color: string, share: number, base: string, surfaces: string[]) {
  let mixed = mixOklab(color, share, base);
  for (let s = share; s > 0 && surfaces.some((surface) => contrastRatio(mixed, surface) < MIN_BRAND_CONTRAST); s -= 0.02) mixed = mixOklab(color, Math.max(0, s - 0.02), base);
  return mixed;
}

/** The weakest mix of `color` into `base`, from `share` up, that stands off every surface by `ratio`. */
function visibleMix(color: string, share: number, base: string, surfaces: string[], ratio: number) {
  let mixed = mixOklab(color, share, base);
  for (let s = share; s < 1 && surfaces.some((surface) => contrastRatio(mixed, surface) < ratio); s += 0.01) mixed = mixOklab(color, Math.min(1, s + 0.01), base);
  return mixed;
}

/** The darkest a brand goes into the dark accent pair: below this the tint would be the page and its text a muted grey. */
const DARK_TINT_MIN_LIGHTNESS = 0.5;

/**
 * The brand's tokens for one theme, the same on every platform. Any #RRGGBB gives readable tokens: a colour that does
 * not pass `brandColorReadable` (saved under an older rule, or set in the deployment) is darkened until it does. In dark
 * mode the brand is lightened until it reads as text on dark surfaces, so a near-black brand still shows.
 */
export function brandTokens(brand: string, theme: "light" | "dark"): BrandTokens {
  if (theme === "light") {
    const accent = mixOklab(brand, 0.12, "#FFFFFF");
    const primary = brandColorReadable(brand) ? brand.toUpperCase() : readableMix(brand, 1, "#000000", LIGHT_SURFACES);
    // From the readable primary, so a pale colour saved under an older rule still has a fill that shows.
    const here = visibleMix(primary, 0.12, "#FFFFFF", HERE_SURFACES.light, HERE_CONTRAST.light);
    return { primary, primaryForeground: "#FFFFFF", accent, accentForeground: readableMix(brand, 0.78, "#000000", [accent, here, ...LIGHT_SURFACES]), here };
  }
  // The tint marks where the member is, so a near-black brand is lifted first: mixed as it is, it would not show.
  const [lightness, a, b] = toOklab(brand);
  const tint = lightness < DARK_TINT_MIN_LIGHTNESS ? oklabToHex([DARK_TINT_MIN_LIGHTNESS, a, b]) : brand;
  const accent = mixOklab(tint, 0.26, "#111216");
  const here = visibleMix(tint, 0.26, "#111216", HERE_SURFACES.dark, HERE_CONTRAST.dark);
  return {
    primary: readableMix(brand, 0.62, "#FFFFFF", [...DARK_SURFACES, DARK_PRIMARY_FOREGROUND]),
    primaryForeground: DARK_PRIMARY_FOREGROUND,
    accent,
    accentForeground: readableMix(tint, 0.35, "#FFFFFF", [accent, here, ...DARK_SURFACES]),
    here,
  };
}

/**
 * The tokens of a server-rendered page or email (all light). The stored colour is free text there: anything that is not
 * #RRGGBB gives the default's.
 */
export const pageBrandTokens = (color: string | null | undefined) => brandTokens(color && HEX_COLOR.test(color) ? color : DEFAULT_BRAND_COLOR, "light");
