import type { Orpc } from "./index";
import { translatedLabels } from "./labels";

/** Why a DM cannot be sent (contract `DmRestriction`), in the words members see (translated when read). Shared by web and mobile. */
export const DM_RESTRICTION_TEXT = translatedLabels({
  blocked_by_you: /* i18n */ { id: "You blocked them, so you can't send messages" },
  blocked_you: /* i18n */ { id: "They aren't accepting your direct messages right now" },
  dms_off: /* i18n */ { id: "You turned off direct messages. You can only talk to admins and moderators." },
  their_dms_off: /* i18n */ { id: "They turned off direct messages" },
  community_dms_off: /* i18n */ { id: "This community turned off direct messages between members. You can contact an admin or moderator." },
  dms_disabled: /* i18n */ { id: "An admin turned off direct messages for you. You can contact an admin or moderator." },
  agent_not_invited: /* i18n */ { id: "They only accept Agents they contacted first" },
  too_new: /* i18n */ { id: "New members can message other members after they've been in the community for a while" },
  chat_disabled: /* i18n */ { id: "An admin restricted you from writing in chat spaces" },
  recipient_unclaimed: /* i18n */ { id: "They haven't claimed their account yet, so they can't receive direct messages" },
  level_too_low: /* i18n */ { id: "Unlocks at a higher level. You level up when members like your posts and comments." },
});

export type DmRestrictionCode = keyof typeof DM_RESTRICTION_TEXT;

type Key = readonly unknown[];

export type ChatStreamEvent = {
  type: string;
  roomId?: string;
  actorId?: string | null;
  messageId?: string;
  parentId?: string | null;
};

export type ChatInvalidationKeys = {
  spaces: Key;
  communities: Key;
  chat: Key;
  conversations: Key;
  room: (roomId: string) => Key;
  messages: (roomId: string) => Key;
  pins: (roomId: string) => Key;
  thread: (messageId: string) => Key;
  threads: Key;
  unreadThreads: Key;
  notifications: Key;
};

/** Partial-match TanStack Query keys for every query a live chat event can make stale. */
export function chatInvalidationKeys(orpc: Orpc): ChatInvalidationKeys {
  return {
    spaces: orpc.spaces.list.key(),
    communities: orpc.me.communities.key(),
    chat: orpc.chat.key(),
    conversations: orpc.chat.conversations.key(),
    room: (roomId) => orpc.chat.get.key({ input: { roomId } }),
    messages: (roomId) => orpc.chat.messages.key({ input: { roomId } }),
    pins: (roomId) => orpc.chat.pins.key({ input: { roomId } }),
    thread: (messageId) => orpc.chat.thread.key({ input: { messageId } }),
    threads: orpc.chat.threads.key(),
    unreadThreads: orpc.chat.unreadThreads.key(),
    notifications: orpc.notifications.key(),
  };
}

/**
 * Invalidate only the queries a live stream event can change (shared by web and mobile). Ordinary top-level messages
 * never touch the thread inbox; reactions only touch the room or thread they landed in; reads never touch notifications.
 */
export function invalidateForEvent(
  client: { invalidateQueries: (filters: { queryKey: Key }) => unknown },
  keys: ChatInvalidationKeys,
  event: ChatStreamEvent,
) {
  const hit = (queryKey: Key) => client.invalidateQueries({ queryKey });
  if (event.type === "typing") return;
  if (event.type === "post.created") {
    hit(keys.spaces);
    hit(keys.communities);
    return;
  }
  if (event.type === "read") {
    hit(keys.conversations);
    if (event.roomId) hit(keys.room(event.roomId));
    if (event.messageId) hit(keys.thread(event.messageId));
    hit(keys.threads);
    hit(keys.unreadThreads);
    return;
  }
  // Membership, names, settings or blocks changed: rare, and many chat queries depend on it.
  if (event.type === "room.updated") {
    hit(keys.chat);
    hit(keys.notifications);
    return;
  }
  if (event.type === "reaction") {
    if (event.parentId) {
      hit(keys.thread(event.parentId));
    } else {
      if (event.roomId) hit(keys.messages(event.roomId));
      if (event.messageId) hit(keys.thread(event.messageId));
    }
    hit(keys.notifications);
    return;
  }
  if (event.type === "message.created" || event.type === "message.updated" || event.type === "message.deleted") {
    hit(keys.conversations);
    if (event.roomId) hit(keys.messages(event.roomId));
    if (event.parentId) {
      hit(keys.thread(event.parentId));
      hit(keys.threads);
      hit(keys.unreadThreads);
    } else if (event.type !== "message.created") {
      if (event.roomId) hit(keys.pins(event.roomId));
      if (event.messageId) hit(keys.thread(event.messageId));
      hit(keys.threads);
    }
    hit(keys.notifications);
    return;
  }
  hit(keys.chat);
  hit(keys.notifications);
}
