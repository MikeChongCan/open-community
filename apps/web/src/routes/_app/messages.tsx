import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Outlet, useMatch, useNavigate, useParams } from "@tanstack/react-router";
import { MessagesSquare, MessageSquareText, Settings, SquarePen } from "lucide-react";
import { useState } from "react";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { ConversationRow, NewConversationDialog, UnreadBadge } from "@/components/chat";
import { Button } from "@/components/ui/button";
import { EmptyState, SkeletonList, QueryState } from "@/components/ui/states";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { currentClass, selectedClass } from "@/components/ui/selected";

export const Route = createFileRoute("/_app/messages")({ component: Messages });

const FILTERS = { all: msg`All`, unread: msg`Unread`, agents: msg`Agent` };

/** The inbox (chat spaces, DMs, group DMs) beside the open conversation; on phones one at a time. */
function Messages() {
  const { t } = useLingui();
  const me = useQuery(orpc.me.get.queryOptions());
  const [filter, setFilter] = useState<keyof typeof FILTERS>("all");
  const [creating, setCreating] = useState(false);
  const list = useQuery(orpc.chat.conversations.queryOptions({ input: { filter } }));
  const navigate = useNavigate();
  const roomId = useParams({ strict: false, select: (p) => (p as { roomId?: string }).roomId });
  const onThreads = !!useMatch({ from: "/_app/messages/threads", shouldThrow: false });
  const threads = useQuery(orpc.chat.unreadThreads.queryOptions());
  // On phones the inbox and the open pane show one at a time.
  const detail = !!roomId || onThreads;
  const spaces = list.data?.items.filter((c) => c.kind === "space") ?? [];
  const dms = list.data?.items.filter((c) => c.kind !== "space") ?? [];

  return (
    <div className="flex min-h-0 flex-1">
      <section className={cn("w-full shrink-0 flex-col overflow-y-auto border-r bg-sidebar p-3 shell:flex shell:w-80", detail ? "hidden" : "flex")}>
        <div className="mb-3 flex items-center justify-between px-1">
          <h1 className="min-w-0 truncate text-title-sm">
            <Trans>Messages</Trans>
          </h1>
          <div className="flex shrink-0">
            <Link to="/settings/messages" aria-label={t`Privacy and message settings`} className="rounded-md p-2 text-muted-foreground hover:bg-muted">
              <Settings className="size-4" />
            </Link>
            <button type="button" aria-label={t`New message`} className="rounded-md p-2 text-muted-foreground hover:bg-muted" onClick={() => setCreating(true)}>
              <SquarePen className="size-4" />
            </button>
          </div>
        </div>
        <div className="mb-3 flex flex-wrap gap-1" role="tablist">
          {(Object.keys(FILTERS) as (keyof typeof FILTERS)[]).map((f) => (
            <button
              key={f}
              type="button"
              role="tab"
              aria-selected={filter === f}
              className={cn("inline-flex min-h-9 items-center rounded-md px-2.5 py-1 text-sm sm:min-h-0", filter === f ? selectedClass : "text-muted-foreground hover:bg-muted")}
              onClick={() => setFilter(f)}
            >
              {t(FILTERS[f])}
            </button>
          ))}
        </div>
        <Link
          to="/messages/threads"
          search={{ filter: undefined }}
          className={cn("mb-2 flex min-h-11 items-center gap-2.5 rounded-lg px-2 text-sm hover:bg-muted", onThreads && currentClass)}
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <MessageSquareText className="size-4" />
          </span>
          <span className="min-w-0 truncate">
            <Trans>Threads</Trans>
          </span>
          <UnreadBadge count={threads.data?.unreadThreads ?? 0} />
        </Link>
        {spaces.length > 0 && (
          <div className="px-2 pt-1 pb-1 text-meta font-medium text-muted-foreground">
            <Trans>Chat spaces</Trans>
          </div>
        )}
        {spaces.map((c) => (
          <ConversationRow key={c.id} conversation={c} meId={me.data?.id} active={c.id === roomId} />
        ))}
        {dms.length > 0 && (
          <div className="px-2 pt-3 pb-1 text-meta font-medium text-muted-foreground">
            <Trans>Direct messages</Trans>
          </div>
        )}
        {dms.map((c) => (
          <ConversationRow key={c.id} conversation={c} meId={me.data?.id} active={c.id === roomId} />
        ))}
        {!list.data && <QueryState compact query={list} skeleton={<SkeletonList className="border-0" count={5} />} />}
        {list.isSuccess && list.data.items.length === 0 && (
          <EmptyState
            compact
            icon={MessagesSquare}
            title={filter === "all" ? t`No conversations yet` : t`No matching conversations`}
            {...(filter === "all"
              ? {
                  description: t`Send a member a direct message, or chat with everyone in a chat space.`,
                  action: (
                    <Button size="sm" onClick={() => setCreating(true)}>
                      <Trans>New message</Trans>
                    </Button>
                  ),
                }
              : {
                  action: (
                    <Button size="sm" variant="outline" onClick={() => setFilter("all")}>
                      <Trans>Show all conversations</Trans>
                    </Button>
                  ),
                })}
          />
        )}
      </section>
      <section className={cn("min-w-0 flex-1", detail ? "flex" : "hidden shell:flex")}>
        <Outlet />
      </section>
      {creating && (
        <NewConversationDialog
          open
          onOpenChange={setCreating}
          onOpened={(id) => {
            setCreating(false);
            navigate({ to: "/messages/$roomId", params: { roomId: id }, search: { thread: undefined } });
          }}
        />
      )}
    </div>
  );
}
