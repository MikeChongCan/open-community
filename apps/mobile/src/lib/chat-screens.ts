import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { textToDoc, type Doc, type RichNode } from "@terminus/client";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Keyboard } from "react-native";
import { client, orpc } from "@/lib/api";
import { useChatPollInterval } from "@/lib/chat-events";
import { confirmAction, notice } from "@/lib/confirm";
import { haptics } from "@/lib/haptics";
import type { ChatMessage, Conversation } from "@/lib/types";
import { pickAndUploadImage } from "@/lib/upload";

/** Quick reactions offered on a message (member-chosen emoji, so they stay emoji). */
export const QUICK_EMOJI = ["👍", "❤️", "😂", "🎉", "🙏", "👀"];

export const CONVERSATION_FILTERS = { all: "全部", unread: "未读", agents: "Agent" } as const;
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

/** 消息: the filtered conversation list, live over the event stream and polled when it is down. */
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
  const confirmLeave = (roomId: string) => confirmAction("退出这个群聊？", "退出后看不到之后的消息。", "退出", () => leave.mutate({ roomId }));
  const toggleMute = (room: Conversation) => (room.muted ? unmute.mutate({ roomId: room.id }) : mute.mutate({ roomId: room.id }));
  return { markRead, markUnread, leave, mute, unmute, toggleMute, confirmLeave };
}

/** A message's actions: reactions, delete, mark unread, pin, report. */
export function useMessageActions(m: ChatMessage) {
  const refresh = useChatRefresh();
  const react = useMutation(orpc.reactions.toggle.mutationOptions({ onSuccess: refresh, onError: (e) => notice(e.message) }));
  const remove = useMutation(orpc.chat.delete.mutationOptions({ onSuccess: refresh, onError: (e) => notice(e.message) }));
  const unread = useMutation(orpc.chat.markUnread.mutationOptions({ onSuccess: () => (refresh(), notice("已标为未读")) }));
  const pin = useMutation(orpc.chat.pin.mutationOptions({ onSuccess: refresh, onError: (e) => notice(e.message) }));
  const toggle = (emoji: string) => {
    haptics.light();
    react.mutate({ subjectType: "message", subjectId: m.id, emoji });
  };
  const confirmRemove = () => confirmAction("删除这条消息？", m.replyCount ? "话题里的回复会保留。" : undefined, "删除", () => remove.mutate({ messageId: m.id }));
  return { toggle, confirmRemove, markUnread: () => unread.mutate({ roomId: m.roomId, messageId: m.id }), togglePin: () => pin.mutate({ messageId: m.id, pinned: !m.pinnedAt }) };
}

/** The message input: plain text and pictures; tells the others "正在输入" at most every three seconds. */
export function useComposer(roomId: string, parentId?: string) {
  const refresh = useChatRefresh();
  const [text, setText] = useState("");
  const [pictures, setPictures] = useState<{ url: string; name: string }[]>([]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastTyping = useRef(0);
  const send = useMutation(
    orpc.chat.send.mutationOptions({
      onSuccess: () => {
        setText("");
        setPictures([]);
        void refresh();
      },
      onError: () => haptics.error(),
    }),
  );
  const onChange = (t: string) => {
    setText(t);
    if (t && Date.now() - lastTyping.current > 3000) {
      lastTyping.current = Date.now();
      client.chat.typing({ roomId }).catch(() => {});
    }
  };
  const addPicture = async () => {
    setError(null);
    setUploading(true);
    try {
      const upload = await pickAndUploadImage({ purpose: "chat_attachment", roomId });
      if (upload) setPictures((p) => [...p, { url: upload.url, name: upload.filename }]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  };
  const removePicture = (url: string) => setPictures((x) => x.filter((y) => y.url !== url));
  const empty = !text.trim() && pictures.length === 0;
  /** `toDoc` turns the text into paragraphs (the @mention picker passes its own, which writes mention nodes). */
  const submit = (toDoc: (t: string) => Doc = textToDoc) => {
    if (empty || uploading || send.isPending) return;
    haptics.light();
    const nodes: RichNode[] = [...(text.trim() ? (toDoc(text.trim()).content as RichNode[]) : []), ...pictures.map((p) => ({ type: "image", attrs: { src: p.url, alt: p.name } }))];
    send.mutate({ roomId, parentId, body: { type: "doc", content: nodes } });
  };
  return { text, onChange, pictures, addPicture, removePicture, uploading, error, send, submit, empty };
}

/** 新消息: search people; pick one for a DM, or several people (no agents) for a group. */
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
