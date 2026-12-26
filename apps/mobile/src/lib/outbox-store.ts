import { useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";
import { client, orpc } from "@/lib/api";
import { drafts, useDraft } from "@/lib/draft-store";
import { haptics } from "@/lib/haptics";
import { createOutbox, outboxKey, type Outgoing } from "@/lib/outbox";
import { sendOnce } from "@/lib/send-once";
import type { ChatMessage } from "@/lib/types";

const outbox = createOutbox<Outgoing>(drafts, (o) => outboxKey(o.roomId, o.parentId));

/** Send one, and put the server's copy where the conversation is cached, so it never blinks out in between. */
const deliver = (queryClient: QueryClient) => async (item: Outgoing) => {
  let message: ChatMessage;
  try {
    message = await sendOnce(queryClient, () => client.chat.send({ roomId: item.roomId, parentId: item.parentId, body: { type: "doc", content: item.nodes as never }, clientKey: item.id }));
  } catch (error) {
    haptics.error();
    throw error;
  }
  if (item.parentId) {
    queryClient.setQueriesData<{ items: ChatMessage[] }>({ queryKey: orpc.chat.thread.key({ input: { messageId: item.parentId } }) }, (data) =>
      data && !data.items.some((m) => m.id === message.id) ? { ...data, items: [...data.items, message] } : data,
    );
  } else {
    queryClient.setQueriesData<InfiniteData<{ items: ChatMessage[] }>>({ queryKey: orpc.chat.messages.key({ input: { roomId: item.roomId } }) }, (data) => {
      const [newest, ...older] = data?.pages ?? [];
      if (!data || !newest || newest.items.some((m) => m.id === message.id)) return data;
      return { ...data, pages: [{ ...newest, items: [message, ...newest.items] }, ...older] };
    });
  }
  void queryClient.invalidateQueries({ queryKey: orpc.chat.key() });
};

/** What a conversation (or thread) is still sending, and what can be done with each. */
export function useOutbox(roomId: string, parentId?: string) {
  const queryClient = useQueryClient();
  const [items] = useDraft<Outgoing[]>(outboxKey(roomId, parentId));
  return {
    items: items ?? [],
    sending: outbox.sending,
    send: (nodes: unknown[], text: string) => void outbox.add({ id: randomUUID(), roomId, parentId, nodes, text, createdAt: Date.now() }, deliver(queryClient)),
    retry: (item: Outgoing) => void outbox.retry(item, deliver(queryClient)),
    discard: outbox.discard,
  };
}
