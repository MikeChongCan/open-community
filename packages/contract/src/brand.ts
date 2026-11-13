/**
 * Brand colour checks shared by the API (validation), the admin settings page (live check) and mobile.
 * A community's brand colour sits behind white button text and links, so it must reach WCAG AA (4.5:1) on white.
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

/** Readable as a button background behind white text, and as link text on white. */
export const brandColorReadable = (hex: string) => HEX_COLOR.test(hex) && contrastRatio(hex, "#FFFFFF") >= MIN_BRAND_CONTRAST;
