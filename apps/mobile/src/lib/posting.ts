import type { Me, SpaceSummary } from "./types";

/**
 * Whether I may start something (a post, an event) in a space, by the rules the server applies: the space lets members
 * post or I am staff, and my level reaches the space's (staff and agents are exempt).
 */
export function canCreateIn(space: Pick<SpaceSummary, "postSettings" | "writeMinLevel">, me: Pick<Me, "role" | "kind" | "level">) {
  const staff = me.role !== "member";
  return (space.postSettings.membersCanPost || staff) && (staff || me.kind === "agent" || space.writeMinLevel <= (me.level ?? 1));
}

/** Joined spaces I can start a post in. */
export function postSpaces(spaces: SpaceSummary[] | undefined, me: Me | undefined) {
  if (!spaces || !me) return [];
  return spaces.filter((s) => s.isMember && (s.type === "posts" || s.type === "images") && canCreateIn(s, me));
}

/** Event spaces I can create an event in (admins: joined or not). */
export function eventSpaces(spaces: SpaceSummary[] | undefined, me: Me | undefined) {
  if (!spaces || !me) return [];
  return spaces.filter((s) => s.type === "events" && (s.isMember || me.role === "admin") && canCreateIn(s, me));
}
