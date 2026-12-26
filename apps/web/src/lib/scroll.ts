import { useCallback, useState, useSyncExternalStore } from "react";

const subscribe = (onChange: () => void) => {
  window.addEventListener("scroll", onChange, { passive: true });
  window.addEventListener("resize", onChange);
  return () => {
    window.removeEventListener("scroll", onChange);
    window.removeEventListener("resize", onChange);
  };
};

/** True once the element has scrolled up past `top` pixels from the top of the window (a sticky bar's height). */
export function useScrolledPast(element: () => Element | null, top: number) {
  return useSyncExternalStore(
    subscribe,
    () => {
      const found = element();
      return !!found && found.getBoundingClientRect().bottom < top;
    },
    () => false,
  );
}

/**
 * True while a scrolling box holds more past its end than it shows, along one axis: the box then fades its end rather
 * than slicing a row. Attach the returned ref to the box. Its children are watched, so content that loads counts.
 */
export function useMoreAtEnd(axis: "x" | "y") {
  const [more, setMore] = useState(false);
  const ref = useCallback(
    (box: HTMLElement | null) => {
      if (!box) return;
      const measure = () =>
        setMore(axis === "x" ? box.scrollWidth - box.clientWidth - box.scrollLeft > 1 : box.scrollHeight - box.clientHeight - box.scrollTop > 1);
      const sizes = new ResizeObserver(measure);
      const watch = () => {
        sizes.disconnect();
        for (const el of [box, ...box.children]) sizes.observe(el);
        measure();
      };
      const children = new MutationObserver(watch);
      children.observe(box, { childList: true });
      box.addEventListener("scroll", measure, { passive: true });
      watch();
      return () => {
        sizes.disconnect();
        children.disconnect();
        box.removeEventListener("scroll", measure);
      };
    },
    [axis],
  );
  return [ref, more] as const;
}
