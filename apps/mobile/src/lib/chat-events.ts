import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { orpc, streamClient } from "./api";
import { chatInvalidationKeys, invalidateForEvent } from "./stream-invalidation";
import { liveStream } from "./live-stream";

type ChatEvent = { type: string; roomId: string; actorId: string | null; messageId?: string; parentId?: string | null; spaceId?: string; postId?: string };

// Who is typing where (roomId → actorId → until, ms) and whether the live stream is up.
const typing = new Map<string, Map<string, number>>();
let connected = false;
const listeners = new Set<() => void>();
let version = 0;
const bump = () => {
  version++;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Actor ids typing in a room right now. */
export function useTyping(roomId: string) {
  useSyncExternalStore(subscribe, () => version);
  // eslint-disable-next-line react-hooks/purity -- typing entries expire by time; each render must filter against the current clock, not one frozen at the last store change.
  const now = Date.now();
  return [...(typing.get(roomId)?.entries() ?? [])].filter(([, until]) => until > now).map(([id]) => id);
}

/**
 * How often a chat list should poll: rarely while the live stream is up (a safety net), every few seconds when it
 * is not (no streaming fetch, a proxy that buffers, the stream dropped).
 */
export function useChatPollInterval(fallback = 4000) {
  useSyncExternalStore(subscribe, () => version);
  return connected ? 60_000 : fallback;
}

const keys = chatInvalidationKeys(orpc);
let queryClient: QueryClient | null = null;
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
  if (queryClient) invalidateForEvent(queryClient, keys, event);
};
const stream = liveStream({
  open: (signal) => streamClient.chat.events(undefined, { signal }),
  onEvent: (event) => handle(event as ChatEvent),
  onConnected: (on) => {
    if (connected !== on) {
      connected = on;
      bump();
    }
  },
});

/**
 * The app's one live stream while it is in the foreground, reopened in the community switched to. Every event
 * refetches the chat queries it touches; the stream reconnects with backoff when it drops, and polling takes over meanwhile.
 */
export function useChatEvents(communityId: string | undefined) {
  const client = useQueryClient();
  useEffect(() => {
    if (!communityId) return;
    queryClient = client;
    if (AppState.currentState !== "background") stream.start();
    // In the background the stream would only be cut; reconnect (and refetch) when the app comes back.
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        stream.start();
        client.invalidateQueries({ queryKey: orpc.chat.key() });
      } else stream.stop();
    });
    return () => {
      sub.remove();
      stream.stop();
    };
  }, [communityId, client]);
}
