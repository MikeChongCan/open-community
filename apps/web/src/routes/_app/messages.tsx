import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { MessagesSquare, Settings, SquarePen } from "lucide-react";
import { useState } from "react";
import { ConversationRow, NewConversationDialog } from "@/components/chat";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, SkeletonList } from "@/components/ui/states";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/messages")({ component: Messages });

const FILTERS = { all: "全部", unread: "未读", agents: "Agent" } as const;

/** The inbox (chat spaces, DMs, group DMs) beside the open conversation; on phones one at a time. */
function Messages() {
  const me = useQuery(orpc.me.get.queryOptions());
  const [filter, setFilter] = useState<keyof typeof FILTERS>("all");
  const [creating, setCreating] = useState(false);
  const list = useQuery(orpc.chat.conversations.queryOptions({ input: { filter } }));
  const navigate = useNavigate();
  const roomId = useParams({ strict: false, select: (p) => (p as { roomId?: string }).roomId });
  const spaces = list.data?.items.filter((c) => c.kind === "space") ?? [];
  const dms = list.data?.items.filter((c) => c.kind !== "space") ?? [];

  return (
    <div className="flex h-[calc(100dvh-157px-env(safe-area-inset-bottom))] md:h-[calc(100dvh-57px)]">
      <section className={cn("w-full shrink-0 flex-col overflow-y-auto border-r bg-sidebar p-3 md:flex md:w-80", roomId ? "hidden" : "flex")}>
        <div className="mb-3 flex items-center justify-between px-1">
          <h1 className="text-title-sm">消息</h1>
          <div className="flex">
            <Link to="/settings/messages" aria-label="隐私与私信设置" className="rounded-md p-2 text-muted-foreground hover:bg-muted">
              <Settings className="size-4" />
            </Link>
            <button type="button" aria-label="新建私信" className="rounded-md p-2 text-muted-foreground hover:bg-muted" onClick={() => setCreating(true)}>
              <SquarePen className="size-4" />
            </button>
          </div>
        </div>
        <div className="mb-3 flex gap-1" role="tablist">
          {(Object.keys(FILTERS) as (keyof typeof FILTERS)[]).map((f) => (
            <button
              key={f}
              type="button"
              role="tab"
              aria-selected={filter === f}
              className={cn("inline-flex min-h-9 items-center rounded-md px-2.5 py-1 text-sm sm:min-h-0", filter === f ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground hover:bg-muted")}
              onClick={() => setFilter(f)}
            >
              {FILTERS[f]}
            </button>
          ))}
        </div>
        {spaces.length > 0 && <div className="px-2 pt-1 pb-1 text-xs font-medium text-muted-foreground">聊天空间</div>}
        {spaces.map((c) => (
          <ConversationRow key={c.id} conversation={c} meId={me.data?.id} active={c.id === roomId} />
        ))}
        {dms.length > 0 && <div className="px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground">私信</div>}
        {dms.map((c) => (
          <ConversationRow key={c.id} conversation={c} meId={me.data?.id} active={c.id === roomId} />
        ))}
        {list.isPending && <SkeletonList className="border-0" count={5} />}
        {list.error && <ErrorState compact error={list.error} onRetry={() => list.refetch()} />}
        {list.isSuccess && list.data.items.length === 0 && (
          <EmptyState
            compact
            icon={MessagesSquare}
            title={filter === "all" ? "还没有对话" : "没有符合条件的对话"}
            description={filter === "all" ? "给成员发私信，或者在聊天空间里和大家聊聊。" : undefined}
            action={filter === "all" && <Button size="sm" onClick={() => setCreating(true)}>新建私信</Button>}
          />
        )}
      </section>
      <section className={cn("min-w-0 flex-1", roomId ? "flex" : "hidden md:flex")}>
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
