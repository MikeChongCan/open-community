import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, History, Plus, ThumbsDown, ThumbsUp, UserRound } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Client } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { AgentBadge } from "@/components/actor";
import { AiAnswer, OnlyVisibleLine } from "@/components/ai-answer";
import { HitLink } from "@/components/search";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Skeleton, QueryState, SkeletonList, EmptyState } from "@/components/ui/states";
import { Badge } from "@/components/ui/badge";

export type AssistantConversation = Awaited<ReturnType<Client["assistant"]["start"]>>;
type Message = AssistantConversation["messages"][number];

/** What members see while a person handles the conversation (design v0.4). */
export const CONVERSATION_STATUS = { ai: null, handed_off: msg`Handed to a person`, human: msg`AI paused` } as const;

/** Numbered sources under an answer, each opening what it cites. */
export function Citations({ citations, onNavigate }: { citations: Message["citations"]; onNavigate?: () => void }) {
  if (citations.length === 0) return null;
  return (
    <ol className="space-y-1">
      {citations.map((c) => (
        <li key={`${c.type}:${c.id}`}>
          <HitLink hit={c} onClick={onNavigate} className="flex gap-2 rounded-lg px-2 py-1 text-meta hover:bg-muted">
            <span className="shrink-0 text-muted-foreground tabular-nums">[{c.n}]</span>
            <span className="min-w-0">
              <span className="font-medium">{c.title}</span>
              {c.spaceName && <span className="text-muted-foreground"> · {c.spaceName}</span>}
            </span>
          </HitLink>
        </li>
      ))}
    </ol>
  );
}

/**
 * One message: the member's on the right; the agent's (an AI answer, with sources and 👍/👎) and a person's on the left.
 * `asker` names the member whose conversation this is when someone else reads it.
 */
export function AssistantMessageItem({ message, canRate, asker, onNavigate }: { message: Message; canRate: boolean; asker?: string; onNavigate?: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const rate = useMutation(orpc.assistant.rate.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.assistant.key() }) }));
  if (message.role === "member" && canRate) {
    return <div className="ml-10 self-end rounded-xl bg-accent px-3.5 py-2 text-body whitespace-pre-wrap">{message.text}</div>;
  }
  const answer = (
    <>
      <p className="text-body whitespace-pre-wrap">{message.text}</p>
      <Citations citations={message.citations} onNavigate={onNavigate} />
    </>
  );
  return (
    <div className="flex gap-2.5">
      <ActorAvatar actor={message.author} size={28} />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-1.5 text-meta text-muted-foreground">
          <span className="font-medium text-foreground">{message.author.displayName}</span>
          {message.author.kind === "agent" ? (
            <AgentBadge />
          ) : message.role === "human" ? (
            <span>
              <Trans>(reply from a person)</Trans>
            </span>
          ) : null}
        </div>
        {message.role === "agent" ? (
          <AiAnswer asker={asker} className="space-y-2">
            {answer}
          </AiAnswer>
        ) : (
          answer
        )}
        {message.role === "agent" && canRate && (
          <div className="flex items-center gap-1 text-muted-foreground">
            {([true, false] as const).map((helpful) => (
              <button
                key={String(helpful)}
                type="button"
                aria-label={helpful ? t`Helpful` : t`Not helpful`}
                aria-pressed={message.helpful === helpful}
                className={cn("rounded-md p-1 hover:bg-muted", message.helpful === helpful && "bg-muted text-foreground")}
                disabled={rate.isPending}
                onClick={() => rate.mutate({ messageId: message.id, helpful: message.helpful === helpful ? null : helpful })}
              >
                {helpful ? <ThumbsUp className="size-3.5" /> : <ThumbsDown className="size-3.5" />}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** "Handed to a person" / "AI paused" under the header while a person has the conversation. */
export function StatusBanner({ conversation, ownerName, agentName }: { conversation: AssistantConversation; ownerName?: string | null; agentName?: string | null }) {
  const { t } = useLingui();
  if (conversation.status === "ai") return null;
  const status = CONVERSATION_STATUS[conversation.status];
  const replier = conversation.takenOverBy?.displayName ?? t`The owner`;
  const owner = ownerName ?? t`The owner`;
  return (
    <p role="status" className="flex items-center gap-2 rounded-xl bg-muted px-3 py-2 text-meta">
      <UserRound className="size-4 text-muted-foreground" />
      <span>
        <span className="font-medium">{t(status)}</span>
        <span className="text-muted-foreground">
          {" · "}
          {conversation.status === "human"
            ? t`${replier} is replying to you`
            : agentName
              ? t`${owner} will reply to you here. ${agentName} won't answer for now.`
              : t`${owner} will reply to you here. The assistant won't answer for now.`}
        </span>
      </span>
    </p>
  );
}

/**
 * The members' single "Ask the assistant" entry (design v0.4): the agent's bio and suggested questions, "New chat",
 * answers that cite only what the member can see, 👍/👎, and "Not helpful? Hand it to the owner" when an answer does not help.
 */
export function AssistantPanel({ open, onOpenChange, initial }: { open: boolean; onOpenChange: (open: boolean) => void; initial?: string }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const info = useQuery({ ...orpc.assistant.get.queryOptions(), enabled: open, retry: false });
  const history = useQuery({ ...orpc.assistant.conversations.queryOptions({ input: { limit: 20 } }), enabled: open });
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [text, setText] = useState("");
  const conversation = useQuery({ ...orpc.assistant.conversation.queryOptions({ input: { conversationId: conversationId ?? "" } }), enabled: open && !!conversationId });
  const refresh = (c: AssistantConversation) => {
    queryClient.setQueryData(orpc.assistant.conversation.queryKey({ input: { conversationId: c.id } }), c);
    queryClient.invalidateQueries({ queryKey: orpc.assistant.conversations.key() });
    setConversationId(c.id);
    setText("");
  };
  const start = useMutation(orpc.assistant.start.mutationOptions({ onSuccess: refresh }));
  const send = useMutation(orpc.assistant.send.mutationOptions({ onSuccess: refresh }));
  const handOff = useMutation(orpc.assistant.handOff.mutationOptions({ onSuccess: refresh }));
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open && initial) {
      setConversationId(null);
      start.mutate({ question: initial });
    }
  }, [open, initial]);
  useEffect(() => {
    // A block body: newer browsers return a Promise from scrollIntoView, and React calls whatever an effect returns.
    bottom.current?.scrollIntoView({ block: "end" });
  }, [conversation.data?.messages.length, start.isPending, send.isPending]);
  const c = conversation.data;
  const pending = start.isPending || send.isPending;
  const ask = (q: string) => (c ? send.mutate({ conversationId: c.id, text: q }) : start.mutate({ question: q }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) ask(text.trim());
  };
  const close = () => onOpenChange(false);
  const lastAgent = c ? [...c.messages].reverse().find((m) => m.role === "agent") : undefined;
  const agent = info.data?.agent;
  const agentName = agent?.displayName;
  const ownerName = info.data?.owner?.displayName;
  const error = start.error ?? send.error ?? handOff.error;

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-overlay" />
        <DialogPrimitive.Popup className="fixed inset-y-0 right-0 z-50 flex w-[28rem] max-w-full flex-col border-l bg-popover shadow-modal">
          <header className="space-y-3 border-b p-5">
            <div className="flex items-center gap-3">
              {agent ? <ActorAvatar actor={agent} size={40} /> : <span className="flex size-10 shrink-0 items-center justify-center rounded-[28%] border-[1.5px] border-input bg-muted text-agent-mark">
                  <Bot className="size-5" aria-hidden />
                </span>}
              <div className="min-w-0 flex-1">
                <DialogPrimitive.Title className="truncate font-sans font-semibold text-h2">{agentName ? t`Ask ${agentName}` : t`Ask the assistant`}</DialogPrimitive.Title>
                <DialogPrimitive.Description className="truncate text-meta text-muted-foreground">
                  {info.data?.bio ?? info.data?.description ?? t`Anything about the community`}
                </DialogPrimitive.Description>
              </div>
              <Button size="icon" variant="ghost" aria-label={t`Past chats`} aria-pressed={showHistory} onClick={() => setShowHistory((v) => !v)}>
                <History />
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={() => {
                  setConversationId(null);
                  setShowHistory(false);
                  start.reset();
                }}
              >
                <Plus /> <Trans>New chat</Trans>
              </Button>
            </div>
            {c && <StatusBanner conversation={c} ownerName={ownerName} agentName={agentName} />}
          </header>

          <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-5">
            {info.isError && <p className="text-sm text-muted-foreground">
                <Trans>The community hasn't set up an assistant yet.</Trans>
              </p>}
            {showHistory ? (
              <div className="space-y-1">
                <p className="text-meta font-medium text-muted-foreground">
                  <Trans>Past chats</Trans>
                </p>
                {!history.data && <QueryState compact query={history} skeleton={<SkeletonList className="border-0" />} />}
                {history.data?.items.length === 0 && <EmptyState compact title={t`No chats yet`} noAction="New chat is in the header" />}
                {history.data?.items.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-muted"
                    onClick={() => {
                      setConversationId(h.id);
                      setShowHistory(false);
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate">{h.title}</span>
                    {CONVERSATION_STATUS[h.status] && <Badge>{t(CONVERSATION_STATUS[h.status]!)}</Badge>}
                  </button>
                ))}
              </div>
            ) : c ? (
              <>
                {c.messages.map((m) => (
                  <AssistantMessageItem key={m.id} message={m} canRate onNavigate={close} />
                ))}
                {c.status === "ai" && lastAgent && lastAgent.helpful !== true && (
                  <button
                    type="button"
                    className="self-start text-meta text-accent-foreground hover:underline disabled:opacity-50"
                    disabled={handOff.isPending}
                    onClick={() => handOff.mutate({ conversationId: c.id })}
                  >
                    {ownerName ? <Trans>Not helpful? Hand it to the owner ({ownerName})</Trans> : <Trans>Not helpful? Hand it to the owner</Trans>}
                  </button>
                )}
              </>
            ) : (
              !pending &&
              info.data && (
                <div className="space-y-2">
                  {info.data.suggestedQuestions.length > 0 && (
                    <p className="text-meta font-medium text-muted-foreground">
                      <Trans>Try asking</Trans>
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {info.data.suggestedQuestions.map((q) => (
                      <button key={q} type="button" className="rounded-full border px-3 py-1.5 text-meta hover:bg-muted" onClick={() => ask(q)}>
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              )
            )}
            {pending && <div role="status" aria-label={t`The assistant is looking`}><Skeleton className="h-16 rounded-xl" /></div>}
            {error && <p className="text-sm text-destructive">{error.message}</p>}
            <div ref={bottom} />
          </div>

          <form className="space-y-2 border-t p-4" onSubmit={submit}>
            <div className="flex gap-2">
              <input aria-label={t`Your question`}
                autoFocus
                className="min-w-0 flex-1 rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                placeholder={c && c.status !== "ai" ? t`Leave a message for the owner…` : t`e.g. Where can I download the template from lesson 3?`}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <Button type="submit" className="shrink-0" disabled={!text.trim() || pending || info.isError}>
                <Trans>Send</Trans>
              </Button>
            </div>
            {/* Before the first question; from then on each answer carries the line itself. */}
            {!c && <OnlyVisibleLine />}
          </form>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
