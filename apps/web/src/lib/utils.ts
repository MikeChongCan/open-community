import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// The design system's own font sizes (styles.css --text-*) and shadows: without this, tailwind-merge takes `text-meta`
// for a colour and drops the colour class next to it (e.g. a level badge's white number became invisible).
const twMerge = extendTailwindMerge({
  extend: { classGroups: { "font-size": [{ text: ["meta", "body", "h2", "title-sm", "title", "title-lg", "display"] }], shadow: [{ shadow: ["float", "modal"] }] } },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Smooth scrolling, unless the person asked for less motion (a script's `behavior` overrides the CSS rule). */
export const scrollBehavior = (): ScrollBehavior => (window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

/** A name's first character as a whole code point, so an emoji is not cut in half. */
export const firstChar = (name: string) => Array.from(name.trim())[0] ?? "";
