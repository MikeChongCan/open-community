/** The shell's widths for scripts; the stylesheet names the same ones `shell` (styles.css) and `lg`. */

/** Below the `shell` width: the phone's layout. */
export const PHONE_QUERY = "not all and (min-width: 48rem)";

/** From here the spaces sidebar and the top links show, so the spaces drawer has nothing to do. */
export const SIDEBAR_QUERY = "(min-width: 64rem)";

/** A space, as far as making something in it goes. */
type Space = { type: string; isMember: boolean; canPost: boolean };

/**
 * Whether the page on screen has its own place to make something: the composer on Home, in a space or a chat, "Create"
 * on Events, "Create course" or "New message", the admin pages' own buttons. A phone's header then has no "+": one creation
 * control per screen.
 */
export function pageCreates(pathname: string, viewer: { admin: boolean; canCreateEvent: boolean }, space?: Space) {
  if (pathname === "/" || pathname === "/messages" || pathname.startsWith("/admin")) return true;
  if (pathname === "/events") return viewer.canCreateEvent;
  if (pathname === "/courses") return viewer.admin;
  // Until the space is known nothing is offered, so the header does not flash a button and take it back.
  if (pathname.startsWith("/spaces/")) return !space || (space.isMember && (space.type === "chat" || space.canPost));
  return false;
}
