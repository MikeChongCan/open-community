import type { TextInputInstance } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type MentionPick, type RichNode } from "@terminus/client";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Keyboard } from "react-native";
import { client, orpc } from "@/lib/api";
import { useChatPollInterval } from "@/lib/chat-events";
import { confirmAction, notice } from "@/lib/confirm";
import { haptics } from "@/lib/haptics";
import type { ChatMessage, Conversation } from "@/lib/types";
import { pickAndUploadImage } from "@/lib/upload";
import { useSavedToggle } from "@/components/saved-hooks";
import { useMentions } from "@/components/mention-hooks";
import { useToggleReaction } from "@/components/reaction-hooks";
import { drafts, useDraft, useDraftActor } from "@/lib/draft-store";
import { useOutbox } from "@/lib/outbox-store";
import { t } from "@lingui/core/macro";

/** Quick reactions offered on a message (member-chosen emoji, so they stay emoji). */
export const QUICK_EMOJI = ["👍", "❤️", "😂", "🎉", "🙏", "👀"];

export const CONVERSATION_FILTERS = {
  get all() {
    return t`All`;
  },
  get unread() {
    return t`Unread`;
  },
  get agents() {
    return t`Agents`;
  },
} as const;
export type ConversationFilter = keyof typeof CONVERSATION_FILTERS;

/** Refetch every chat query (lists, messages, threads, pins). */
export function useChatRefresh() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() });
}

/** A conversation's name: the chat space, the group's title, or the other people in it. */
export function conversationName(c: Conversation, myId?: string) {
  return c.space?.name ?? c.title ?? c.participants.filter((p) => p.id !== myId).map((p) => p.displayName).join("、");
}

/** Messages: the filtered conversation list, live over the event stream and polled when it is down. */
export function useConversations() {
  const me = useQuery(orpc.me.get.queryOptions());
  const [filter, setFilter] = useState<ConversationFilter>("all");
  const poll = useChatPollInterval(5000);
  const list = useQuery({ ...orpc.chat.conversations.queryOptions({ input: { filter } }), refetchInterval: poll });
  return { me, filter, setFilter, list };
}

/** What can be done to a conversation from the list: mark it read or unread, mute it, or leave a group. */
export function useConversationActions() {
  const refresh = useChatRefresh();
  const markRead = useMutation(orpc.chat.markRead.mutationOptions({ onSuccess: refresh, onError: (e) => notice(e.message) }));
  const markUnread = useMutation(orpc.chat.markUnread.mutationOptions({ onSuccess: refresh, onError: (e) => notice(e.message) }));
  const leave = useMutation(orpc.chat.leave.mutationOptions({ onSuccess: refresh, onError: (e) => notice(e.message) }));
  const mute = useMutation(orpc.chat.mute.mutationOptions({ onSuccess: refresh, onError: (e) => notice(e.message) }));
  const unmute = useMutation(orpc.chat.unmute.mutationOptions({ onSuccess: refresh, onError: (e) => notice(e.message) }));
  const confirmLeave = (roomId: string) => confirmAction(t`Leave this group?`, t`You won't see new messages after you leave.`, t`Leave`, () => leave.mutate({ roomId }));
  const toggleMute = (room: Conversation) => (room.muted ? unmute.mutate({ roomId: room.id }) : mute.mutate({ roomId: room.id }));
  return { markRead, markUnread, leave, mute, unmute, toggleMute, confirmLeave };
}

/** A message's actions: reactions, delete, mark unread, pin, save, report. */
export function useMessageActions(m: ChatMessage) {
  const refresh = useChatRefresh();
  const react = useToggleReaction();
  const remove = useMutation(orpc.chat.delete.mutationOptions({ onSuccess: refresh, onError: (e) => notice(e.message) }));
  const unread = useMutation(orpc.chat.markUnread.mutationOptions({ onSuccess: () => (refresh(), notice(t`Marked as unread`)) }));
  const pin = useMutation(orpc.chat.pin.mutationOptions({ onSuccess: refresh, onError: (e) => notice(e.message) }));
  const save = useSavedToggle("message", m.id, m.bookmarked);
  const toggle = (emoji: string) => react({ subjectType: "message", subjectId: m.id, emoji, reacted: m.reactions.some((r) => r.emoji === emoji && r.reactedByMe) });
  const confirmRemove = () => confirmAction(t`Delete this message?`, m.replyCount ? t`Replies in the thread will stay.` : undefined, t`Delete`, () => remove.mutate({ messageId: m.id }));
  return { toggle, confirmRemove, markUnread: () => unread.mutate({ roomId: m.roomId, messageId: m.id }), togglePin: () => pin.mutate({ messageId: m.id, pinned: !m.pinnedAt }), saved: save.saved, toggleSaved: save.toggle };
}

type ChatDraft = { text?: string; mentions?: MentionPick[]; pictures?: { url: string; name: string }[] };

/** A chat with no messages yet opens ready to write: the field takes the keyboard once the screen is in place. */
export function useReadyToWrite(empty: boolean) {
  const ref = useRef<TextInputInstance>(null);
  useEffect(() => {
    if (!empty) return;
    const timer = setTimeout(() => ref.current?.focus(), 400);
    return () => clearTimeout(timer);
  }, [empty]);
  return ref;
}

const draftKey = (roomId: string, parentId?: string) => `chat:${roomId}:${parentId ?? ""}`;

/** Put words in a conversation's field for the member to send; what they already typed there stays. */
export function prefillChat(roomId: string, text: string) {
  drafts.set<ChatDraft>(draftKey(roomId), (current) => (current?.text ? current : { ...current, text }));
}

/**
 * The message input: text, mentions and pictures, kept per conversation until sent. Sending clears the field at once
 * and hands the message to the outbox. Tells the others "typing" at most every three seconds.
 */
export function useComposer(roomId: string, parentId?: string) {
  const key = draftKey(roomId, parentId);
  const [draft, setDraft] = useDraft<ChatDraft>(key);
  const text = draft?.text ?? "";
  const pictures = draft?.pictures ?? [];
  const change = (patch: (current: ChatDraft) => ChatDraft) =>
    setDraft((current = {}) => {
      const next = { ...current, ...patch(current) };
      return next.text || next.pictures?.length ? next : undefined;
    });
  const setText = (value: string) => change(() => ({ text: value }));
  const mentions = useMentions(text, setText, [], [draft?.mentions ?? [], (next) => change((d) => ({ mentions: next(d.mentions ?? []) }))]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastTyping = useRef(0);
  const ready = !!useDraftActor();
  const { send } = useOutbox(roomId, parentId);
  const onChange = (value: string) => {
    setText(value);
    if (value && Date.now() - lastTyping.current > 3000) {
      lastTyping.current = Date.now();
      client.chat.typing({ roomId }).catch(() => {});
    }
  };
  const addPicture = async () => {
    setError(null);
    setUploading(true);
    try {
      const upload = await pickAndUploadImage({ purpose: "chat_attachment", roomId });
      if (upload) change((d) => ({ pictures: [...(d.pictures ?? []), { url: upload.url, name: upload.filename }] }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  };
  const removePicture = (url: string) => change((d) => ({ pictures: (d.pictures ?? []).filter((p) => p.url !== url) }));
  const canSend = (!!text.trim() || pictures.length > 0) && !uploading;
  const submit = () => {
    if (!canSend) return;
    haptics.light();
    const body = text.trim();
    const nodes = [...(body ? (mentions.toDoc(body).content as RichNode[]) : []), ...pictures.map((p) => ({ type: "image", attrs: { src: p.url, alt: p.name } }))];
    // The field first: were the app killed in between, the message would be in both, and go twice.
    setDraft(undefined);
    send(nodes, body);
  };
  return { ready, text, onChange, mentions, pictures, addPicture, removePicture, uploading, error, submit, canSend };
}

/** New message: search people; pick one for a DM, or several people (no agents) for a group. */
export type ChatPerson = { id: string; displayName: string; kind: "human" | "agent" };
export function useNewMessage() {
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [picked, setPicked] = useState<ChatPerson[]>([]);
  const [title, setTitle] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const people = useQuery(orpc.chat.people.queryOptions({ input: { q: term || undefined, limit: 30 } }));
  const go = (roomId: string) => router.replace({ pathname: "/messages/[roomId]", params: { roomId } });
  const dm = useMutation(orpc.chat.openDm.mutationOptions({ onSuccess: (c) => go(c.id) }));
  const group = useMutation(orpc.chat.createGroup.mutationOptions({ onSuccess: (c) => go(c.id) }));
  const error = dm.error ?? group.error;
  const toggle = (p: ChatPerson) => setPicked((x) => (x.some((y) => y.id === p.id) ? x.filter((y) => y.id !== p.id) : [...x, p]));
  const start = () => (picked.length === 1 ? dm.mutate({ actorId: picked[0]!.id }) : group.mutate({ actorIds: picked.map((p) => p.id), title: title.trim() || null }));
  const pending = dm.isPending || group.isPending;
  return { q, setQ, picked, toggle, title, setTitle, people, dm, group, error, start, pending };
}

/** Whether the software keyboard is up (iOS: as it starts to move, so insets change with it). */
export function useKeyboardShown() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const ios = process.env.EXPO_OS === "ios";
    const show = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", () => setShown(true));
    const hide = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () => setShown(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return shown;
}
