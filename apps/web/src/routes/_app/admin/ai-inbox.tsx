import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { msg } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatShortTime } from "@terminus/client";
import { AssistantMessageItem, CONVERSATION_STATUS, StatusBanner, type AssistantConversation } from "@/components/assistant";
import { ActorAvatar } from "@/components/actor";
import { inputClass } from "@/components/members";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { EmptyState, QueryState, Skeleton } from "@/components/ui/states";
import { selectedClass } from "@/components/ui/selected";
import { Badge } from "@/components/ui/badge";

type Status = "handed_off" | "human" | "ai" | "all";
const TABS: { status: Status; label: MessageDescriptor }[] = [
  { status: "handed_off", label: msg`Needs a person` },
  { status: "human", label: msg`Handled by a person` },
  { status: "ai", label: msg`AI answering` },
  { status: "all", label: msg`All` },
];

export const Route = createFileRoute("/_app/admin/ai-inbox")({
  validateSearch: (search: Record<string, unknown>): { status?: Status; c?: string } => ({
    status: TABS.some((t) => t.status === search.status) ? (search.status as Status) : undefined,
    c: typeof search.c === "string" ? search.c : undefined,
  }),
  component: AiInbox,
});

const date = (d: Date | string) => formatShortTime(new Date(d));

/** The AI inbox: members' "Ask AI" conversations; take one over (members see "AI paused"), answer, hand it back. */
function AiInbox() {
  const { t, i18n } = useLingui();
  const { status = "handed_off", c } = Route.useSearch();
  const list = useQuery({ ...orpc.assistant.inbox.queryOptions({ input: { status, limit: 50 } }), retry: false });
  if (list.isError)
    return (
      <p className="text-sm text-muted-foreground">
        <Trans>The AI inbox is only open to admins, moderators and Agent owners.</Trans>
      </p>
    );
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-sans font-semibold text-title">
          <Trans>AI inbox</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>Conversations between members and the AI assistant. When a member taps "Not helpful, pass to a person", the conversation shows up under "Needs a person". Once you take over, the assistant pauses and you reply.</Trans>
        </p>
      </div>
      <nav className="flex gap-1 overflow-x-auto border-b pb-2">
        {TABS.map((tab) => (
          <Link
            key={tab.status}
            to="/admin/ai-inbox"
            search={{ status: tab.status === "handed_off" ? undefined : tab.status }}
            className={cn("shrink-0 rounded-md px-3 py-1.5 text-sm whitespace-nowrap", status === tab.status ? selectedClass : "hover:bg-muted")}
          >
            {i18n._(tab.label)}
          </Link>
        ))}
      </nav>
      <div className="divide-y rounded-xl border">
        {!list.data && <QueryState compact query={list} />}
        {list.data?.items.length === 0 && <EmptyState compact title={t`No conversations here`} noAction="Conversations arrive when members ask" />}
        {list.data?.items.map((conv) => {
          const badge: string | MessageDescriptor | null = CONVERSATION_STATUS[conv.status];
          return (
          <div key={conv.id}>
            <Link to="/admin/ai-inbox" search={{ status: status === "handed_off" ? undefined : status, c: c === conv.id ? undefined : conv.id }} className="flex items-center gap-3 px-4 py-3 hover:bg-muted/40">
              <ActorAvatar actor={conv.member} size={32} />
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-2 text-sm">
                  <span className="shrink-0 font-medium">{conv.member.displayName}</span>
                  <span className="truncate text-muted-foreground">{conv.title}</span>
                </span>
                <span className="block truncate text-meta text-muted-foreground">{conv.lastMessage?.excerpt}</span>
              </span>
              {badge && <Badge className="hidden sm:inline-flex">{typeof badge === "string" ? badge : i18n._(badge)}</Badge>}
              <span className="shrink-0 text-meta text-muted-foreground">{date(conv.lastMessageAt)}</span>
            </Link>
            {c === conv.id && <ConversationDetail conversationId={conv.id} />}
          </div>
          );
        })}
      </div>
    </div>
  );
}

function ConversationDetail({ conversationId }: { conversationId: string }) {
  const { t } = useLingui();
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
  if (!conv.data) return <div className="mx-4 mb-4"><QueryState compact query={conv} skeleton={<Skeleton className="h-24 rounded-xl" />} /></div>;
  const c = conv.data;
  const mine = c.status === "human" && c.takenOverBy?.id === me.data?.id;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) send.mutate({ conversationId, text: text.trim() });
  };
  const error = takeOver.error ?? handBack.error ?? send.error;
  const note = c.handoffNote;
  const name = c.member.displayName;
  return (
    <div className="space-y-4 border-t bg-sidebar/50 px-4 py-4">
      <StatusBanner conversation={c} />
      {note && (
        <p className="text-sm text-muted-foreground">
          <Trans>Member's note: {note}</Trans>
        </p>
      )}
      <div className="flex flex-col gap-4">
        {c.messages.map((m) => (
          <AssistantMessageItem key={m.id} message={m} canRate={false} asker={name} />
        ))}
      </div>
      {error && <p className="text-sm text-destructive">{error.message}</p>}
      <div className="flex flex-wrap gap-2">
        {!mine && (
          <Button size="sm" disabled={takeOver.isPending} onClick={() => takeOver.mutate({ conversationId })}>
            <Trans>Take over conversation</Trans>
          </Button>
        )}
        {c.status !== "ai" && (
          <Button size="sm" variant="outline" disabled={handBack.isPending} onClick={() => handBack.mutate({ conversationId })}>
            <Trans>Hand back to the AI assistant</Trans>
          </Button>
        )}
      </div>
      {mine && (
        <form className="flex gap-2" onSubmit={submit}>
          <input aria-label={t`Reply to ${name}…`} className={`${inputClass} bg-background`} placeholder={t`Reply to ${name}…`} value={text} onChange={(e) => setText(e.target.value)} />
          <Button type="submit" disabled={!text.trim() || send.isPending}>
            <Trans>Send</Trans>
          </Button>
        </form>
      )}
    </div>
  );
}
