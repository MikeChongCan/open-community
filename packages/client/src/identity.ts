import { contrastRatio, MIN_BRAND_CONTRAST } from "@terminus/contract";

/** A person's look without a photo. Web and mobile share it, so one name has one colour and one set of initials. */

function hueFromName(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (Math.imul(hash, 31) + name.charCodeAt(i)) >>> 0;
  return hash % 360;
}

function hslToHex(hue: number, saturation: number, lightness: number): string {
  const chroma = saturation * Math.min(lightness, 1 - lightness);
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    return Math.round((lightness - chroma * Math.max(Math.min(k - 3, 9 - k, 1), -1)) * 255);
  };
  return `#${[0, 8, 4].map((n) => channel(n).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

/** Fill behind white initials: the name's hue at 38% lightness, darkened until white reaches 4.5:1 (yellow-greens need it). */
export function avatarFill(name: string): string {
  const hue = hueFromName(name);
  let lightness = 38;
  let fill = hslToHex(hue, 0.45, lightness / 100);
  while (lightness > 8 && contrastRatio(fill, "#FFFFFF") < MIN_BRAND_CONTRAST) fill = hslToHex(hue, 0.45, --lightness / 100);
  return fill;
}

/** First character of each of the first two words, uppercased. "" for a blank name. */
export function avatarInitials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => (Array.from(word)[0] ?? "").toUpperCase())
    .join("");
}
