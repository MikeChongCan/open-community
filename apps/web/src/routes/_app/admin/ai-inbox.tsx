import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { AssistantMessageItem, CONVERSATION_STATUS, StatusBanner, type AssistantConversation } from "@/components/assistant";
import { ActorAvatar } from "@/components/actor";
import { inputClass } from "@/components/members";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/ui/states";

type Status = "handed_off" | "human" | "ai" | "all";
const TABS: { status: Status; label: string }[] = [
  { status: "handed_off", label: "待人工处理" },
  { status: "human", label: "人工处理中" },
  { status: "ai", label: "AI 回答中" },
  { status: "all", label: "全部" },
];

export const Route = createFileRoute("/_app/admin/ai-inbox")({
  validateSearch: (search: Record<string, unknown>): { status?: Status; c?: string } => ({
    status: TABS.some((t) => t.status === search.status) ? (search.status as Status) : undefined,
    c: typeof search.c === "string" ? search.c : undefined,
  }),
  component: AiInbox,
});

const date = (d: Date | string) => new Date(d).toLocaleString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** The AI inbox: members' "问知了" conversations; take one over (members see "AI 已暂停"), answer, hand it back. */
function AiInbox() {
  const { status = "handed_off", c } = Route.useSearch();
  const list = useQuery({ ...orpc.assistant.inbox.queryOptions({ input: { status, limit: 50 } }), retry: false });
  if (list.isError) return <p className="text-sm text-muted-foreground">AI 收件箱只对管理员、版主和 Agent 的负责人开放。</p>;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-heading text-title">AI 收件箱</h1>
        <p className="mt-1 text-sm text-muted-foreground">成员和知了的对话。成员点了「没帮助，转给负责人」的会出现在「待人工处理」；接管后知了暂停，由你回复。</p>
      </div>
      <nav className="flex gap-1 overflow-x-auto border-b pb-2">
        {TABS.map((t) => (
          <Link
            key={t.status}
            to="/admin/ai-inbox"
            search={{ status: t.status === "handed_off" ? undefined : t.status }}
            className={cn("rounded-md px-3 py-1.5 text-sm whitespace-nowrap", status === t.status ? "bg-accent font-medium text-accent-foreground" : "hover:bg-muted")}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      <div className="divide-y rounded-2xl border">
        {list.data?.items.length === 0 && <EmptyState compact title="这里没有对话" />}
        {list.data?.items.map((conv) => (
          <div key={conv.id}>
            <Link to="/admin/ai-inbox" search={{ status: status === "handed_off" ? undefined : status, c: c === conv.id ? undefined : conv.id }} className="flex items-center gap-3 px-4 py-3 hover:bg-muted/40">
              <ActorAvatar actor={conv.member} size={32} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-sm">
                  <span className="font-medium">{conv.member.displayName}</span>
                  <span className="truncate text-muted-foreground">{conv.title}</span>
                </span>
                <span className="block truncate text-xs text-muted-foreground">{conv.lastMessage?.excerpt}</span>
              </span>
              {CONVERSATION_STATUS[conv.status] && <span className="rounded-sm bg-muted px-1.5 text-xs text-muted-foreground">{CONVERSATION_STATUS[conv.status]}</span>}
              <span className="text-xs text-muted-foreground">{date(conv.lastMessageAt)}</span>
            </Link>
            {c === conv.id && <ConversationDetail conversationId={conv.id} />}
          </div>
        ))}
      </div>
    </div>
  );
}

function ConversationDetail({ conversationId }: { conversationId: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const me = useQuery(orpc.me.get.queryOptions());
  const conv = useQuery(orpc.assistant.conversation.queryOptions({ input: { conversationId } }));
  const done = (c: AssistantConversation) => {
    queryClient.setQueryData(orpc.assistant.conversation.queryKey({ input: { conversationId } }), c);
    queryClient.invalidateQueries({ queryKey: orpc.assistant.inbox.key() });
    // Follow the conversation to the tab its new status lives in, so it stays open after a takeover or hand-back.
    navigate({ to: "/admin/ai-inbox", search: (prev) => ({ status: prev.status === "all" ? "all" : c.status === "handed_off" ? undefined : c.status, c: c.id }), replace: true });
  };
  const takeOver = useMutation(orpc.assistant.takeOver.mutationOptions({ onSuccess: done }));
  const handBack = useMutation(orpc.assistant.handBack.mutationOptions({ onSuccess: done }));
  const send = useMutation(orpc.assistant.send.mutationOptions({ onSuccess: (c) => (done(c), setText("")) }));
  const [text, setText] = useState("");
  if (!conv.data) return <div className="mx-4 mb-4 h-24 animate-pulse rounded-xl bg-muted" />;
  const c = conv.data;
  const mine = c.status === "human" && c.takenOverBy?.id === me.data?.id;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) send.mutate({ conversationId, text: text.trim() });
  };
  const error = takeOver.error ?? handBack.error ?? send.error;
  return (
    <div className="space-y-4 border-t bg-sidebar/50 px-4 py-4">
      <StatusBanner conversation={c} />
      {c.handoffNote && <p className="text-sm text-muted-foreground">成员留言：{c.handoffNote}</p>}
      <div className="flex flex-col gap-4">
        {c.messages.map((m) => (
          <AssistantMessageItem key={m.id} message={m} canRate={false} />
        ))}
      </div>
      {error && <p className="text-sm text-destructive">{error.message}</p>}
      <div className="flex flex-wrap gap-2">
        {!mine && (
          <Button size="sm" disabled={takeOver.isPending} onClick={() => takeOver.mutate({ conversationId })}>
            接管对话
          </Button>
        )}
        {c.status !== "ai" && (
          <Button size="sm" variant="outline" disabled={handBack.isPending} onClick={() => handBack.mutate({ conversationId })}>
            交还给知了
          </Button>
        )}
      </div>
      {mine && (
        <form className="flex gap-2" onSubmit={submit}>
          <input className={`${inputClass} bg-background`} placeholder={`回复 ${c.member.displayName}……`} value={text} onChange={(e) => setText(e.target.value)} />
          <Button type="submit" disabled={!text.trim() || send.isPending}>
            发送
          </Button>
        </form>
      )}
    </div>
  );
}
