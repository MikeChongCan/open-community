import { useState } from "react";

/** The shape of each picture seen, by address: it keeps its size the next time it is on screen. */
const ratios = new Map<string, number>();

/** Width over height of the picture at `src`: 4:3 until it has been seen once. */
export function usePictureRatio(src: string) {
  const [state, setState] = useState(() => ({ src, ratio: ratios.get(src) ?? 4 / 3 }));
  // A recycled row may hand over another picture.
  const ratio = state.src === src ? state.ratio : (ratios.get(src) ?? 4 / 3);
  const remember = (next: number) => {
    ratios.set(src, next);
    setState({ src, ratio: next });
  };
  return [ratio, remember] as const;
}
