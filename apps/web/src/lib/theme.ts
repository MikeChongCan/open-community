import { useEffect, useState } from "react";

export type ThemeChoice = "system" | "light" | "dark";
const KEY = "terminus-theme";

const read = (): ThemeChoice => {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
};

const apply = (choice: ThemeChoice) => {
  const dark = choice === "dark" || (choice === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
};

/** Light, dark or the system's: kept per browser (a viewer convenience), applied to <html> (index.html does the first paint). */
export function useTheme() {
  const [choice, setChoice] = useState<ThemeChoice>(read);
  useEffect(() => {
    apply(choice);
    if (choice !== "system") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => apply("system");
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [choice]);
  const set = (next: ThemeChoice) => {
    try {
      if (next === "system") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, next);
    } catch {
      // Private windows may refuse storage; the choice still applies to this visit.
    }
    setChoice(next);
  };
  return [choice, set] as const;
}

/** The community's brand colour replaces --primary / --accent (styles.css `[data-brand]`); null restores the default blue. */
export function useBrandColor(color: string | null | undefined) {
  useEffect(() => {
    const root = document.documentElement;
    if (color) {
      root.style.setProperty("--brand", color);
      root.dataset.brand = "";
    } else {
      root.style.removeProperty("--brand");
      delete root.dataset.brand;
    }
  }, [color]);
}
