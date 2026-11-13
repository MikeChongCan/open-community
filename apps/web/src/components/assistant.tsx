import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { History, Plus, ShieldCheck, ThumbsDown, ThumbsUp, UserRound } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Client } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { AgentBadge } from "@/components/actor";
import { HitLink, ONLY_VISIBLE } from "@/components/search";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";

export type AssistantConversation = Awaited<ReturnType<Client["assistant"]["start"]>>;
type Message = AssistantConversation["messages"][number];

/** What members see while a person handles the conversation (design v0.4). */
export const CONVERSATION_STATUS = { ai: null, handed_off: "已转人工", human: "AI 已暂停" } as const;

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

/** One message: the member's on the right; the agent's (with sources and 👍/👎) and a person's on the left. */
export function AssistantMessageItem({ message, canRate, onNavigate }: { message: Message; canRate: boolean; onNavigate?: () => void }) {
  const queryClient = useQueryClient();
  const rate = useMutation(orpc.assistant.rate.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.assistant.key() }) }));
  if (message.role === "member" && canRate) {
    return <div className="ml-10 self-end rounded-2xl rounded-br-md bg-accent px-3.5 py-2 text-body whitespace-pre-wrap">{message.text}</div>;
  }
  return (
    <div className="flex gap-2.5">
      <ActorAvatar actor={message.author} size={28} />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex items-center gap-1.5 text-meta text-muted-foreground">
          <span className="font-medium text-foreground">{message.author.displayName}</span>
          {message.author.kind === "agent" ? <AgentBadge /> : message.role === "human" ? <span>（人工回复）</span> : null}
        </div>
        <p className="text-body whitespace-pre-wrap">{message.text}</p>
        <Citations citations={message.citations} onNavigate={onNavigate} />
        {message.role === "agent" && canRate && (
          <div className="flex items-center gap-1 text-muted-foreground">
            {([true, false] as const).map((helpful) => (
              <button
                key={String(helpful)}
                type="button"
                aria-label={helpful ? "有帮助" : "没帮助"}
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

/** "已转人工" / "AI 已暂停" under the header while a person has the conversation. */
export function StatusBanner({ conversation, ownerName }: { conversation: AssistantConversation; ownerName?: string | null }) {
  if (conversation.status === "ai") return null;
  return (
    <p role="status" className="flex items-center gap-2 rounded-xl bg-muted px-3 py-2 text-meta">
      <UserRound className="size-4 text-muted-foreground" />
      <span>
        <span className="font-medium">{CONVERSATION_STATUS[conversation.status]}</span>
        <span className="text-muted-foreground">
          {conversation.status === "human"
            ? ` · ${conversation.takenOverBy?.displayName ?? "负责人"} 正在回复你`
            : ` · ${ownerName ?? "负责人"} 会在这里回复你，知了暂时不回答`}
        </span>
      </span>
    </p>
  );
}

/**
 * The members' single "问知了" entry (design v0.4): the agent's bio and suggested questions, "新对话", answers that
 * cite only what the member can see, 👍/👎, and "没帮助，转给负责人" when an answer does not help.
 */
export function AssistantPanel({ open, onOpenChange, initial }: { open: boolean; onOpenChange: (open: boolean) => void; initial?: string }) {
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
  useEffect(() => bottom.current?.scrollIntoView({ block: "end" }), [conversation.data?.messages.length, start.isPending, send.isPending]);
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
  const error = start.error ?? send.error ?? handOff.error;

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 bg-overlay" />
        <DialogPrimitive.Popup className="fixed inset-y-0 right-0 flex w-[28rem] max-w-full flex-col border-l bg-background shadow-xl">
          <header className="space-y-3 border-b p-5">
            <div className="flex items-center gap-3">
              {agent ? <ActorAvatar actor={agent} size={40} /> : <span className="flex size-10 items-center justify-center rounded-[11px] border border-input bg-muted font-semibold">知</span>}
              <div className="min-w-0 flex-1">
                <DialogPrimitive.Title className="font-heading text-h2">问知了</DialogPrimitive.Title>
                <DialogPrimitive.Description className="truncate text-meta text-muted-foreground">
                  {info.data?.bio ?? info.data?.description ?? "社区里的任何问题"}
                </DialogPrimitive.Description>
              </div>
              <Button size="icon" variant="ghost" aria-label="历史对话" aria-pressed={showHistory} onClick={() => setShowHistory((v) => !v)}>
                <History />
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setConversationId(null);
                  setShowHistory(false);
                  start.reset();
                }}
              >
                <Plus /> 新对话
              </Button>
            </div>
            {c && <StatusBanner conversation={c} ownerName={info.data?.owner?.displayName} />}
          </header>

          <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-5">
            {info.isError && <p className="text-sm text-muted-foreground">社区还没有设置知了。</p>}
            {showHistory ? (
              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground">历史对话</p>
                {history.data?.items.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">还没有对话。</p>}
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
                    {CONVERSATION_STATUS[h.status] && <span className="rounded-sm bg-muted px-1.5 text-xs text-muted-foreground">{CONVERSATION_STATUS[h.status]}</span>}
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
                    没帮助？转给负责人{info.data?.owner ? `（${info.data.owner.displayName}）` : ""}
                  </button>
                )}
              </>
            ) : (
              !pending &&
              info.data && (
                <div className="space-y-2">
                  {info.data.suggestedQuestions.length > 0 && <p className="text-xs font-medium text-muted-foreground">可以这样问</p>}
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
            {pending && <div className="h-16 animate-pulse rounded-xl bg-muted" aria-label="知了正在查找" />}
            {error && <p className="text-sm text-destructive">{error.message}</p>}
            <div ref={bottom} />
          </div>

          <form className="space-y-2 border-t p-4" onSubmit={submit}>
            <div className="flex gap-2">
              <input
                autoFocus
                className="flex-1 rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                placeholder={c && c.status !== "ai" ? "留言给负责人……" : "例如：第 3 课的模板在哪里下载？"}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <Button type="submit" disabled={!text.trim() || pending || info.isError}>
                发送
              </Button>
            </div>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <ShieldCheck className="size-3.5" /> {ONLY_VISIBLE}
            </p>
          </form>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
