import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { Client } from "@terminus/client";
import { ChevronLeft, MessagesSquare } from "lucide-react";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { ActorAvatar, UnreadBadge } from "@/components/chat";
import { Button } from "@/components/ui/button";
import { EmptyState, QueryState, SkeletonList } from "@/components/ui/states";
import { orpc } from "@/lib/api";
import { conversationName, formatChatTime } from "@/lib/chat";
import { cn } from "@/lib/utils";
import { LoadMore } from "@/components/ui/load-more";
import { selectedClass } from "@/components/ui/selected";

type Thread = Awaited<ReturnType<Client["chat"]["threads"]>>["items"][number];

const FILTERS = { all: msg`All`, unread: msg`Unread` };
type Filter = keyof typeof FILTERS;

export const Route = createFileRoute("/_app/messages/threads")({
  validateSearch: (search: Record<string, unknown>): { filter?: "unread" } => ({ filter: search.filter === "unread" ? "unread" : undefined }),
  component: Threads,
});

/** Every thread the member started, replied in, was mentioned in or follows, across chat spaces and DMs, latest reply first. */
function Threads() {
  const { t } = useLingui();
  const { filter = "all" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const me = useQuery(orpc.me.get.queryOptions());
  const list = useInfiniteQuery(
    orpc.chat.threads.infiniteOptions({
      input: (cursor: string | undefined) => ({ filter, limit: 20, cursor }),
      initialPageParam: undefined,
      getNextPageParam: (last) => last.nextCursor ?? undefined,
    }),
  );
  return (
    <div className="flex min-h-0 w-full flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-3">
        <Link to="/messages" aria-label={t`Back`} className="rounded-md p-1 text-muted-foreground hover:bg-muted shell:hidden">
          <ChevronLeft className="size-5" />
        </Link>
        <div className="min-w-0">
          <h2 className="text-body font-semibold">
            <Trans>Threads</Trans>
          </h2>
          <p className="hidden truncate text-meta text-muted-foreground sm:block">
            <Trans>Threads you started, replied in, were mentioned in or follow, across all conversations</Trans>
          </p>
        </div>
        <div className="ml-auto flex shrink-0 gap-1 whitespace-nowrap" role="tablist">
          {(Object.keys(FILTERS) as Filter[]).map((f) => (
            <button
              key={f}
              type="button"
              role="tab"
              aria-selected={filter === f}
              className={cn("inline-flex min-h-9 items-center rounded-md px-2.5 py-1 text-sm sm:min-h-0", filter === f ? selectedClass : "text-muted-foreground hover:bg-muted")}
              onClick={() => navigate({ search: { filter: f === "all" ? undefined : f }, replace: true })}
            >
              {t(FILTERS[f])}
              {f === "unread" && (list.data?.pages[0]?.unreadThreads ?? 0) > 0 && <UnreadBadge count={list.data!.pages[0]!.unreadThreads} className="ml-1.5" />}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <QueryState
          query={list}
          skeleton={<SkeletonList className="border-0" count={5} />}
          isEmpty={(d) => d.pages[0]?.items.length === 0}
          empty={
            <EmptyState
              icon={MessagesSquare}
              title={filter === "all" ? t`No threads yet` : t`No unread threads`}
              description={
                filter === "all"
                  ? t`Tap "Reply in thread" on a message to start one. Threads you take part in or are mentioned in show up here.`
                  : t`Threads show up here when they get new replies.`
              }
              action={
                filter === "all" ? (
                  <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/messages" />}>
                    <Trans>Go to messages</Trans>
                  </Button>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => navigate({ search: { filter: undefined }, replace: true })}>
                    <Trans>Show all threads</Trans>
                  </Button>
                )
              }
            />
          }
        >
          {(data) => (
            <div className="mx-auto max-w-2xl space-y-2">
              {data.pages
                .flatMap((p) => p.items)
                .map((th) => (
                  <ThreadRow key={th.root.id} thread={th} meId={me.data?.id} />
                ))}
              <LoadMore query={list} />
            </div>
          )}
        </QueryState>
      </div>
    </div>
  );
}

function ThreadRow({ thread: t, meId }: { thread: Thread; meId?: string }) {
  const c = t.conversation;
  const unread = t.unreadCount > 0;
  return (
    <Link
      to="/messages/$roomId"
      params={{ roomId: c.id }}
      search={{ thread: t.root.id }}
      className={cn("block rounded-xl border bg-card p-3.5 hover:bg-muted/50", unread && "border-primary/40")}
    >
      <div className="flex items-center gap-2 text-meta text-muted-foreground">
        {c.space ? <span aria-hidden>{c.space.emoji ?? "#"}</span> : null}
        <span className={cn("truncate", unread && "font-medium text-foreground")}>{conversationName(c, meId)}</span>
        <span className="ml-auto shrink-0">{formatChatTime(t.lastReply.createdAt)}</span>
      </div>
      <div className="mt-2 flex gap-2.5">
        <ActorAvatar actor={t.root.author} size={32} />
        <div className="min-w-0 flex-1">
          <p className="text-sm">
            <span className="font-medium">{t.root.author.displayName}</span>
          </p>
          <p className={cn("line-clamp-2 text-sm", t.root.deleted ? "text-muted-foreground italic" : unread ? "font-medium" : "text-foreground")}>
            {t.root.deleted ? <Trans>Message deleted</Trans> : t.root.bodyText}
          </p>
          <p className="mt-1.5 line-clamp-2 text-sm text-muted-foreground">
            <span className="font-medium text-foreground/80">{t.lastReply.author.displayName}:</span> 
            {t.lastReply.excerpt}
          </p>
          <div className="mt-2 flex items-center gap-2 text-meta">
            <span className="font-medium text-accent-foreground">
              <Plural value={t.replyCount} one="# reply" other="# replies" />
            </span>
            {unread && <UnreadBadge count={t.unreadCount} className="ml-0" />}
          </div>
        </div>
      </div>
    </Link>
  );
}
