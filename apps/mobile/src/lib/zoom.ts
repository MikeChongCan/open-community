/** The full-screen picture's zoom on Android (components/picture-page.android.tsx). Pure, so it is tested. */

export type Size = { width: number; height: number };
export type Zoom = { scale: number; x: number; y: number };

export const MAX_ZOOM = 4;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** A picture of `ratio` (width / height) fitted into the page; the whole page until its size is known. */
export function fitted(page: Size, ratio: number | null): Size {
  if (!ratio) return page;
  return ratio > page.width / page.height ? { width: page.width, height: page.width / ratio } : { width: page.height * ratio, height: page.height };
}

/** Never further than the picture's own edge: a side smaller than the page stays centred. */
export function bounded(zoom: Zoom, page: Size, picture: Size): Zoom {
  const scale = clamp(zoom.scale, 1, MAX_ZOOM);
  const maxX = Math.max(0, (picture.width * scale - page.width) / 2);
  const maxY = Math.max(0, (picture.height * scale - page.height) / 2);
  // `+ 0`: a limit of zero clamps to -0.
  return { scale, x: clamp(zoom.x, -maxX, maxX) + 0, y: clamp(zoom.y, -maxY, maxY) + 0 };
}

/** Scale by `change` around the point between the fingers, so what is under it stays under it. */
export function pinched(zoom: Zoom, change: number, focal: { x: number; y: number }, page: Size, picture: Size): Zoom {
  const scale = clamp(zoom.scale * change, 1, MAX_ZOOM);
  const ratio = scale / zoom.scale;
  const fx = focal.x - page.width / 2;
  const fy = focal.y - page.height / 2;
  return bounded({ scale, x: fx - (fx - zoom.x) * ratio, y: fy - (fy - zoom.y) * ratio }, page, picture);
}
