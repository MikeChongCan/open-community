/**
 * The shape and motion every screen shares. Radius has four steps, each with one job; a fully round shape stays size / 2 and
 * an inner corner is never rounder than its container.
 */
export const RADIUS = {
  /** A label: a badge, a tag, a skeleton line. */
  label: 6,
  /** A control: a chip-sized button, a date tile. */
  control: 8,
  /** A field, or a small picture. */
  field: 10,
  /** A container: a card, a picture, a grouped section. */
  container: 12,
  /** A sheet's surface and a chat bubble. */
  sheet: 20,
  /** A pill or a capsule. */
  full: 999,
} as const;

/** iOS press feedback, one value everywhere (Android keeps its ripples). */
export const PRESSED_OPACITY = 0.65;

/** Press, hover and colour; menus, dialogs, toasts and the like pop. One curve. */
export const MOTION = { fast: 120, base: 200, curve: [0.2, 0, 0, 1] as const };

/**
 * The system's soft scroll edge under the floating tab bar (iOS 26): the content behind the glass fades out, so its
 * text does not compete with the tab labels.
 */
export const TAB_SCROLL_EDGES = { top: "automatic", bottom: "soft", left: "automatic", right: "automatic" } as const;

/**
 * Press feedback for a Pressable that has no colour of its own to build one from (Android; ignored elsewhere). Mid grey
 * reads on both themes, and drawing in the foreground keeps it visible over an opaque child.
 */
export const RIPPLE = { color: "#8080802E", foreground: true } as const;
