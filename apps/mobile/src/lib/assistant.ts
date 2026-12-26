import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Client } from "@terminus/client";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { orpc } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import { t } from "@lingui/core/macro";

export type AssistantConversation = Awaited<ReturnType<Client["assistant"]["start"]>>;
export type AssistantMessage = AssistantConversation["messages"][number];

/** What members see while a person handles the conversation. */
export const ASSISTANT_STATUS = {
  ai: null,
  get handed_off() {
    return t`Handed off to a person`;
  },
  get human() {
    return t`AI paused`;
  },
} as const;

/** Helpful / Not helpful on an answer (pressing the chosen one again clears it). */
export function useRateAnswer() {
  const queryClient = useQueryClient();
  const rate = useMutation(orpc.assistant.rate.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.assistant.key() }) }));
  const set = (message: AssistantMessage, helpful: boolean) => {
    haptics.selection();
    rate.mutate({ messageId: message.id, helpful: message.helpful === helpful ? null : helpful });
  };
  return { set, pending: rate.isPending };
}

/**
 * Ask the assistant: the agent's info, my history, the open conversation, asking (a new conversation or a follow-up), and handing
 * off to a person. Opened from search with `q`: asks it right away.
 */
export function useAssistant() {
  const { q } = useLocalSearchParams<{ q?: string }>();
  const queryClient = useQueryClient();
  const info = useQuery({ ...orpc.assistant.get.queryOptions(), retry: false });
  const history = useQuery(orpc.assistant.conversations.queryOptions({ input: { limit: 20 } }));
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [text, setText] = useState("");
  const conversation = useQuery({ ...orpc.assistant.conversation.queryOptions({ input: { conversationId: conversationId ?? "" } }), enabled: !!conversationId });
  const refresh = (c: AssistantConversation) => {
    queryClient.setQueryData(orpc.assistant.conversation.queryKey({ input: { conversationId: c.id } }), c);
    queryClient.invalidateQueries({ queryKey: orpc.assistant.conversations.key() });
    setConversationId(c.id);
    setText("");
  };
  const start = useMutation(orpc.assistant.start.mutationOptions({ onSuccess: refresh }));
  const send = useMutation(orpc.assistant.send.mutationOptions({ onSuccess: refresh }));
  const handOff = useMutation(orpc.assistant.handOff.mutationOptions({ onSuccess: refresh }));
  const asked = useRef(false);
  useEffect(() => {
    if (q && !asked.current) {
      asked.current = true;
      start.mutate({ question: q });
    }
  }, [q, start]);
  const c = conversation.data;
  const pending = start.isPending || send.isPending;
  const ask = (question: string) => (c ? send.mutate({ conversationId: c.id, text: question }) : start.mutate({ question }));
  const lastAgent = c ? [...c.messages].reverse().find((m) => m.role === "agent") : undefined;
  const error = start.error ?? send.error ?? handOff.error;
  const newConversation = () => {
    setConversationId(null);
    setShowHistory(false);
    start.reset();
  };
  const openConversation = (id: string) => {
    setConversationId(id);
    setShowHistory(false);
  };
  return { info, history, conversation: c, showHistory, setShowHistory, text, setText, pending, ask, lastAgent, error, handOff, newConversation, openConversation };
}
