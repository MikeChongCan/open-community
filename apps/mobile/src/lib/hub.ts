/** What a scroll view says about itself, in the parts that decide whether the name row is shown. */
export type ScrollPosition = { y: number; contentHeight: number; viewportHeight: number };

/**
 * The hub's name row leaves when the page is scrolled down and comes back at the top. It only leaves when the page can
 * still scroll once the row is gone: on a short page, leaving would jump back to the top and bring the row in again.
 */
export function nameRowHidden(hidden: boolean, { y, contentHeight, viewportHeight }: ScrollPosition, rowHeight: number): boolean {
  if (y <= 0) return false;
  if (!hidden && y > rowHeight / 2 && contentHeight - viewportHeight > rowHeight * 2) return true;
  return hidden;
}

/** Which of the Home hub's pages have scrolled their name row away. One store, read by the header and the buttons. */
export function createHubStore(rowHeight: number) {
  const hidden = new Set<string>();
  const listeners = new Set<() => void>();
  return {
    hidden: (page: string) => hidden.has(page),
    report(page: string, position: ScrollPosition) {
      const next = nameRowHidden(hidden.has(page), position, rowHeight);
      if (next === hidden.has(page)) return;
      if (next) hidden.add(page);
      else hidden.delete(page);
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
