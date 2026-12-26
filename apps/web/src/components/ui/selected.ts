/**
 * The looks of "this one" (design system §1, §4), one each, everywhere:
 * - where you are (the sidebar item, the bottom tab, a header icon's page): the `here` fill with accent
 *   text and icon, because blue marks you, and the strongest fill around it;
 * - the section that holds it (the top bar, the section row): quieter, ink and semibold over a blue bar at every width,
 *   so two rows never look equally chosen;
 * - the chosen sort, filter, tab or option: a neutral fill with ink text. No muted text on it (below 4.5:1).
 */
export const currentClass = "bg-here font-semibold text-accent-foreground hover:bg-here";

/** The same on a router link, which carries `.active` while it is the current page. */
export const currentLinkClass = "[&.active]:bg-here [&.active]:font-semibold [&.active]:text-accent-foreground [&.active]:hover:bg-here";

export const sectionClass = "font-semibold text-foreground after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary";

export const selectedClass = "bg-control-selected font-medium text-control-selected-foreground hover:bg-control-selected";
