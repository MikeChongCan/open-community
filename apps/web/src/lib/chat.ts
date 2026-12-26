import { t } from "@lingui/core/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { chatInvalidationKeys, DM_RESTRICTION_TEXT, formatClock, formatDate, intlTag, invalidateForEvent, type Client, daysBetween, zonedParts } from "@terminus/client";
import { client, orpc } from "@/lib/api";

export type Conversation = Awaited<ReturnType<Client["chat"]["get"]>>;
export type ChatMessage = Awaited<ReturnType<Client["chat"]["send"]>>;
export type ChatEvent = { type: string; roomId: string; actorId: string | null; messageId?: string; parentId?: string | null };

// Who is typing where: roomId → actorId → until (ms). Shown for a few seconds after the last event.
const typing = new Map<string, Map<string, number>>();
const listeners = new Set<() => void>();
let version = 0;
const bump = () => {
  version++;
  for (const l of listeners) l();
};

/** Actor ids typing in a room right now. */
export function useTyping(roomId: string) {
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
  const now = Date.now();
  return [...(typing.get(roomId)?.entries() ?? [])].filter(([, until]) => until > now).map(([id]) => id);
}

/**
 * One live stream per tab (server-sent events through the oRPC client), reopened in the community switched to. Every event refetches the
 * chat queries it touches; the stream reconnects with backoff when it drops.
 */
export function useChatEvents(communityId: string | undefined) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!communityId) return;
    const controller = new AbortController();
    let delay = 1000;
    const run = async () => {
      while (!controller.signal.aborted) {
        try {
          const stream = await client.chat.events(undefined, { signal: controller.signal });
          delay = 1000;
          for await (const event of stream) handle(event);
        } catch {
          // Dropped or failed: try again shortly.
        }
        if (controller.signal.aborted) break;
        await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(delay * 2, 30_000);
      }
    };
    const keys = chatInvalidationKeys(orpc);
    const handle = (event: ChatEvent) => {
      if (event.type === "typing") {
        if (!event.actorId) return;
        const room = typing.get(event.roomId) ?? new Map<string, number>();
        room.set(event.actorId, Date.now() + 4000);
        typing.set(event.roomId, room);
        bump();
        setTimeout(bump, 4100);
        return;
      }
      if (event.type === "message.created" && event.actorId) typing.get(event.roomId)?.delete(event.actorId);
      invalidateForEvent(queryClient, keys, event);
    };
    void run();
    return () => controller.abort();
  }, [communityId, queryClient]);
}

/** A conversation's display name: the chat space, the group's name, or the other people in it. */
export function conversationName(c: Conversation, meId: string | undefined) {
  if (c.space) return c.space.name;
  if (c.title) return c.title;
  const others = c.participants.filter((p) => p.id !== meId);
  return others.length ? new Intl.ListFormat(intlTag(), { style: "short", type: "conjunction" }).format(others.map((p) => p.displayName)) : t`Just you`;
}

export { formatChatTime } from "@terminus/client";

/** The time on an inbox row, as short as it can be: "10:12", "Mon", "Oct 3", "10/3/25". */
export function formatInboxTime(d: Date, now = new Date()) {
  const days = daysBetween(d, now);
  if (days === 0) return formatClock(d);
  if (days > 0 && days < 7) return formatDate(d, { weekday: "short" });
  return formatDate(d, zonedParts(d).year === zonedParts(now).year ? { month: "short", day: "numeric" } : { year: "2-digit", month: "numeric", day: "numeric" });
}

/** The conversation someone wrote in last, or none when nobody has written yet. */
export function newestConversation(conversations: Conversation[]) {
  return conversations.reduce<Conversation | undefined>((best, c) => (c.lastMessageAt && (!best?.lastMessageAt || c.lastMessageAt > best.lastMessageAt) ? c : best), undefined);
}

/** "Today", "Yesterday", "October 3", or "October 3, 2025" for another year. */
export function formatDayLabel(d: Date, now = new Date()) {
  const days = daysBetween(d, now);
  if (days === 0) return t`Today`;
  if (days === 1) return t`Yesterday`;
  return formatDate(d, zonedParts(d).year === zonedParts(now).year ? { month: "long", day: "numeric" } : { year: "numeric", month: "long", day: "numeric" });
}

export const unreadLabel = (n: number) => (n > 99 ? "99+" : String(n));

export type DmRestriction = NonNullable<Conversation["restriction"]>;

/** Why a DM cannot be sent, in the words members see. */
export const RESTRICTION_TEXT: Record<DmRestriction, string> = DM_RESTRICTION_TEXT;

export { REPORT_REASONS, type ReportReason } from "@terminus/client";

/** Whether a space page is a conversation: it then fits the window like Messages does. A locked one is a normal page. */
export const isChatScreen = (space: { type: string; canView: boolean } | undefined) => space?.type === "chat" && space.canView;
