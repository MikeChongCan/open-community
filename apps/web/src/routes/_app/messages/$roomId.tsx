import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft, MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { AgentBadge, ConversationView, ReportDialog, ThreadPanel, useReportMessage } from "@/components/chat";
import { Menu, MenuItem } from "@/components/ui/menu";
import { orpc } from "@/lib/api";
import { conversationName } from "@/lib/chat";
import { cn } from "@/lib/utils";
import { SkeletonList } from "@/components/ui/states";

export const Route = createFileRoute("/_app/messages/$roomId")({
  validateSearch: (search: Record<string, unknown>) => ({ thread: typeof search.thread === "string" ? search.thread : undefined }),
  component: Conversation,
});

function Conversation() {
  const { roomId } = Route.useParams();
  const { thread } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const me = useQuery(orpc.me.get.queryOptions());
  const conversation = useQuery({ ...orpc.chat.get.queryOptions({ input: { roomId } }), retry: false });
  const openThread = (id: string | undefined) => navigate({ search: { thread: id }, replace: !id });
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() });
  const block = useMutation(orpc.chat.block.mutationOptions({ onSuccess: invalidate }));
  const unblock = useMutation(orpc.chat.unblock.mutationOptions({ onSuccess: invalidate }));
  const leave = useMutation(orpc.chat.leave.mutationOptions({ onSuccess: () => (invalidate(), navigate({ to: "/messages" })) }));
  const report = useReportMessage(me.data?.id);
  const [reportingMember, setReportingMember] = useState(false);

  if (conversation.isError) {
    return (
      <div className="m-auto space-y-2 text-center">
        <p className="font-semibold">找不到这个对话</p>
        <Link to="/messages" className="text-sm text-accent-foreground hover:underline">
          回到消息
        </Link>
      </div>
    );
  }
  const c = conversation.data;
  if (!c) return <div className="flex-1 p-4"><SkeletonList className="border-0" count={4} /></div>;
  const others = c.participants.filter((p) => p.id !== me.data?.id);
  const other = c.kind === "dm" ? others[0] : undefined;
  // Admins and moderators cannot be blocked.
  const blockExempt = !!other?.staff;
  const header = (
    <div className="flex items-center gap-2 border-b px-3 py-3">
      <Link to="/messages" aria-label="返回" className="rounded-md p-1 text-muted-foreground hover:bg-muted md:hidden">
        <ChevronLeft className="size-5" />
      </Link>
      <div className="min-w-0">
        <h2 className="flex items-center gap-1.5 truncate text-body font-semibold">
          {c.space && <span>{c.space.emoji ?? "#"}</span>}
          {conversationName(c, me.data?.id)}
          {c.kind === "dm" && others[0]?.kind === "agent" && <AgentBadge />}
        </h2>
        {c.kind === "group" && <p className="truncate text-xs text-muted-foreground">{c.participants.map((p) => p.displayName).join("、")}</p>}
        {c.space && (
          <Link to="/spaces/$spaceId" params={{ spaceId: c.space.id }} className="text-xs text-muted-foreground hover:underline">
            打开空间
          </Link>
        )}
      </div>
      {c.kind !== "space" && (
        <div className="ml-auto">
          <Menu label="对话菜单" trigger={<MoreHorizontal className="size-4" />}>
            {c.kind === "dm" && other && c.restriction === "blocked_by_you" && <MenuItem onClick={() => unblock.mutate({ actorId: other.id })}>取消屏蔽</MenuItem>}
            {c.kind === "dm" && other && c.restriction !== "blocked_by_you" && !blockExempt && (
              <MenuItem
                danger
                hint="对方不能再给你发私信，也不会收到通知"
                onClick={() => confirm(`屏蔽 ${other.displayName}？`) && block.mutate({ actorId: other.id })}
              >
                屏蔽此人
              </MenuItem>
            )}
            {c.kind === "dm" && other && (
              <MenuItem danger onClick={() => setReportingMember(true)}>
                举报此人
              </MenuItem>
            )}
            {c.kind === "group" && (
              <MenuItem danger onClick={() => confirm("退出这个群组私信？") && leave.mutate({ roomId: c.id })}>
                退出群组
              </MenuItem>
            )}
          </Menu>
        </div>
      )}
    </div>
  );
  return (
    <div className="flex min-w-0 flex-1">
      <div className={cn("min-w-0 flex-1", thread && "hidden lg:block")}>
        <ConversationView conversation={c} meId={me.data?.id} onOpenThread={openThread} header={header} extraMenu={report.extraMenu} />
      </div>
      {thread && (
        <div className="w-full shrink-0 border-l lg:w-96">
          <ThreadPanel conversation={c} messageId={thread} onClose={() => openThread(undefined)} extraMenu={report.extraMenu} />
        </div>
      )}
      {report.dialog}
      {reportingMember && other && <ReportDialog subject={{ type: "member", id: other.id, label: other.displayName }} open onOpenChange={setReportingMember} />}
    </div>
  );
}
