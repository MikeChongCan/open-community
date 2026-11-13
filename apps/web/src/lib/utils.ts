import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// The design system's own font sizes (styles.css --text-*): without this, tailwind-merge takes `text-meta` for a
// colour and drops the colour class next to it (e.g. a level badge's white number became invisible).
const twMerge = extendTailwindMerge({ extend: { classGroups: { "font-size": [{ text: ["meta", "body", "h2", "title", "display"] }] } } });

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
