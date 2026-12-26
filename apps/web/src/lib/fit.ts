/**
 * How many of a row's items fit in `available` px, in order, leaving room for the "More" button when not all do.
 * The first item always shows. Widths and `gap` are what the browser measured.
 */
export function fitCount(widths: number[], more: number, gap: number, available: number): number {
  // Fractions of a pixel add up: a row that is over by less than half a pixel is not cut.
  const room = available + 0.5;
  if (widths.reduce((sum, w) => sum + w, 0) + gap * Math.max(0, widths.length - 1) <= room) return widths.length;
  let used = more;
  let count = 0;
  for (const width of widths) {
    used += width + gap;
    if (used > room) break;
    count++;
  }
  return Math.max(1, count);
}
