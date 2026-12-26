import { dayOf } from "@terminus/client";

type Message = { id: string; createdAt: Date | string; deleted: boolean; author: { id: string } };

/** The same author writing again within five minutes on the same day reads as one group, like Slack. */
const GROUP_MS = 5 * 60_000;
export function continues(prev: Message | undefined, m: Message) {
  if (!prev || prev.author.id !== m.author.id || prev.deleted || m.deleted) return false;
  const a = new Date(prev.createdAt);
  const b = new Date(m.createdAt);
  return dayOf(a) === dayOf(b) && b.getTime() - a.getTime() < GROUP_MS;
}

/** Where "New messages" goes: after the last message the reader had read (null: none yet), or at one they marked unread. */
export type NewMark = { after: string | null } | { from: string };

/**
 * The index, in oldest-first `items`, that the "New messages" line sits above, or -1 for none. With older pages still to
 * load, a line at the very top would be a guess: the first new message may be further back.
 */
export function firstNew(items: Message[], mark: NewMark | undefined, meId: string | undefined, olderPages: boolean) {
  if (!mark) return -1;
  if ("from" in mark) return items.findIndex((m) => m.id === mark.from);
  const i = items.findIndex((m) => (mark.after === null || m.id > mark.after) && m.author.id !== meId && !m.deleted);
  return i === 0 && olderPages ? -1 : i;
}
