import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { DM_RESTRICTION_TEXT, type Client } from "@terminus/client";
import { client, orpc } from "@/lib/api";

export type Conversation = Awaited<ReturnType<Client["chat"]["get"]>>;
export type ChatMessage = Awaited<ReturnType<Client["chat"]["send"]>>;
export type ChatEvent = { type: string; roomId: string; actorId: string; messageId?: string; parentId?: string | null };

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
    const handle = (event: ChatEvent) => {
      if (event.type === "typing") {
        const room = typing.get(event.roomId) ?? new Map<string, number>();
        room.set(event.actorId, Date.now() + 4000);
        typing.set(event.roomId, room);
        bump();
        setTimeout(bump, 4100);
        return;
      }
      // A new post only moves space unread counts; leave chat and notification queries alone.
      if (event.type === "post.created") {
        queryClient.invalidateQueries({ queryKey: orpc.spaces.list.key() });
        queryClient.invalidateQueries({ queryKey: orpc.me.communities.key() });
        return;
      }
      if (event.type === "message.created") typing.get(event.roomId)?.delete(event.actorId);
      queryClient.invalidateQueries({ queryKey: orpc.chat.key() });
      if (event.type !== "read" && event.type !== "typing") queryClient.invalidateQueries({ queryKey: orpc.notifications.key() });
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
  return others.map((p) => p.displayName).join("、") || "只有你";
}

export { formatChatTime } from "@terminus/client";

/** 今天, 昨天, 10月3日, or 2025年10月3日 for another year. */
export function formatDayLabel(d: Date, now = new Date()) {
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86_400_000);
  if (days === 0) return "今天";
  if (days === 1) return "昨天";
  return d.toLocaleDateString("zh-CN", d.getFullYear() === now.getFullYear() ? { month: "long", day: "numeric" } : { year: "numeric", month: "long", day: "numeric" });
}

export const unreadLabel = (n: number) => (n > 99 ? "99+" : String(n));

export type DmRestriction = NonNullable<Conversation["restriction"]>;

/** Why a DM cannot be sent, in the words members see. */
export const RESTRICTION_TEXT: Record<DmRestriction, string> = DM_RESTRICTION_TEXT;

export { REPORT_REASONS, type ReportReason } from "@terminus/client";
