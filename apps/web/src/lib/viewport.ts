import { useSyncExternalStore } from "react";

/*
 * What the member can actually see. CSS units do not follow the on-screen keyboard everywhere (iOS Safari keeps
 * `100dvh` and lays the keyboard over the page), so a screen that must fit the window takes its box from the visual
 * viewport.
 */

/** Below this visible height (the keyboard is up, or a phone lies on its side) a chat drops app chrome to keep room. */
export const SHORT_VIEWPORT = 500;

export type VisibleBox = { top: number; height: number; short: boolean };

/** The box to fill, or null while the page is pinch-zoomed: then the visual viewport is a magnifier, not the screen. */
export function visibleBox(viewport: { offsetTop: number; height: number; scale: number }): VisibleBox | null {
  if (viewport.scale > 1.01) return null;
  const height = Math.round(viewport.height);
  return { top: Math.max(0, Math.round(viewport.offsetTop)), height, short: height < SHORT_VIEWPORT };
}

const subscribe = (onChange: () => void) => {
  const viewport = window.visualViewport;
  viewport?.addEventListener("resize", onChange);
  viewport?.addEventListener("scroll", onChange);
  return () => {
    viewport?.removeEventListener("resize", onChange);
    viewport?.removeEventListener("scroll", onChange);
  };
};

/** `useSyncExternalStore` compares snapshots by identity, so the box travels as a string. */
const snapshot = () => {
  const box = window.visualViewport && visibleBox(window.visualViewport);
  return box ? `${box.top} ${box.height}` : "";
};

/** The visible box, live; null where it cannot be measured (then CSS `100dvh` stands). */
export function useVisibleViewport(): VisibleBox | null {
  const value = useSyncExternalStore(subscribe, snapshot, () => "");
  if (!value) return null;
  const [top, height] = value.split(" ").map(Number) as [number, number];
  return { top, height, short: height < SHORT_VIEWPORT };
}
