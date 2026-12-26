import { keyedStore } from "@/lib/keyed-store";
import { newKey } from "@/lib/new-key";
import { EMPTY_DOC, type Doc } from "@/lib/richtext";

/*
 * What a member has written under a post or in a conversation and not got across: the text in the box, and the comments
 * or messages on their way. Held outside the page, per member and per place they wrote it, so it never lands in another
 * place and is still there when they come back.
 */

/**
 * A comment or message on its way. Its words are fixed when it leaves the box, so one key (`id`, sent as `clientKey`)
 * is right for every try: resending one whose answer was lost finds what was saved. `error` stays while it is sent
 * again, until it gets across.
 */
export type Outgoing = { id: string; body: Doc; sending: boolean; error: Error | null };
export type MessageDraft = { body: Doc; outgoing: Outgoing[] };
type Send = (body: Doc, clientKey: string) => Promise<unknown>;

const store = keyedStore<MessageDraft>({ body: EMPTY_DOC, outgoing: [] });

/** Under a post, or under a comment on it. */
export const commentPlace = (viewerId: string | undefined, postId: string, parentId?: string) => [viewerId, postId, parentId].join("/");
/** In a conversation, or in a thread of it. */
export const chatPlace = (viewerId: string | undefined, roomId: string, rootId?: string) => [viewerId, "chat", roomId, rootId].join("/");

/** Signing out leaves no written words behind, in the box or on their way. */
export const forgetMessages = store.clear;

export const useMessageDraft = store.use;
export const readMessageDraft = store.read;
export const writeMessage = (place: string, body: Doc) => store.write(place, (draft) => ({ ...draft, body }));

/** What did not get across, oldest first. */
export const unsent = (draft: MessageDraft) => draft.outgoing.filter((m) => m.error);
export const isSending = (draft: MessageDraft) => draft.outgoing.some((m) => m.sending);

export const discardMessage = (place: string, id: string) => store.write(place, (draft) => ({ ...draft, outgoing: draft.outgoing.filter((m) => m.id !== id) }));

async function deliver(place: string, { id, body }: Pick<Outgoing, "id" | "body">, send: Send): Promise<boolean> {
  const update = (change: Partial<Outgoing>) => store.write(place, (draft) => ({ ...draft, outgoing: draft.outgoing.map((m) => (m.id === id ? { ...m, ...change } : m)) }));
  update({ sending: true });
  try {
    await send(body, id);
    discardMessage(place, id);
    return true;
  } catch (error) {
    update({ sending: false, error: error as Error });
    return false;
  }
}

/** Takes the text out of the box and sends it. Resolves with whether it got across; if not, it waits in `outgoing`. */
export function sendMessage(place: string, send: Send): Promise<boolean> {
  const message: Outgoing = { id: newKey(), body: store.read(place).body, sending: true, error: null };
  store.write(place, (draft) => ({ body: EMPTY_DOC, outgoing: [...draft.outgoing, message] }));
  return deliver(place, message, send);
}

/** Sends one that did not get across again. */
export async function resendMessage(place: string, id: string, send: Send): Promise<boolean> {
  const message = store.read(place).outgoing.find((m) => m.id === id);
  if (!message || message.sending) return false;
  return deliver(place, message, send);
}
