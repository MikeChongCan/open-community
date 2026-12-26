import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft, MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatList } from "@terminus/client";
import { AgentBadge, ConversationAvatar, ConversationView, MuteMenuItem, ReportDialog, ThreadPanel, useMute, useReportMessage } from "@/components/chat";
import { DetailState } from "@/components/detail-state";
import { OnlineText } from "@/components/members";
import { askToConfirm } from "@/components/ui/confirm-dialog";
import { toast, undoToast } from "@/components/ui/toast";
import { Menu, MenuItem } from "@/components/ui/menu";
import { orpc, isMissing } from "@/lib/api";
import { conversationName } from "@/lib/chat";
import { cn } from "@/lib/utils";
import { SkeletonList, QueryState } from "@/components/ui/states";

export const Route = createFileRoute("/_app/messages/$roomId")({
  validateSearch: (search: Record<string, unknown>) => ({ thread: typeof search.thread === "string" ? search.thread : undefined }),
  component: Conversation,
});

function Conversation() {
  const { t } = useLingui();
  const { roomId } = Route.useParams();
  const { thread } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const me = useQuery(orpc.me.get.queryOptions());
  const conversation = useQuery({ ...orpc.chat.get.queryOptions({ input: { roomId } }), retry: false });
  const openThread = (id: string | undefined) => navigate({ search: { thread: id }, replace: !id });
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() });
  const onError = (e: Error) => toast({ message: e.message, tone: "error" });
  const block = useMutation(orpc.chat.block.mutationOptions({ onSuccess: invalidate, onError }));
  const unblock = useMutation(orpc.chat.unblock.mutationOptions({ onSuccess: invalidate, onError }));
  const leave = useMutation(
    orpc.chat.leave.mutationOptions({
      onSuccess: async (_, left) => {
        // Out of the cached lists first: the inbox opens the newest conversation it knows, which may be the one just left.
        queryClient.setQueriesData<{ items: { id: string }[] }>({ queryKey: orpc.chat.conversations.key() }, (list) => list && { ...list, items: list.items.filter((item) => item.id !== left.roomId) });
        await navigate({ to: "/messages" });
        await invalidate();
      },
      onError,
    }),
  );
  const toggleMute = useMute();
  const report = useReportMessage(me.data?.id);
  const [reportingMember, setReportingMember] = useState(false);

  if (isMissing(conversation.error)) {
    return (
      <DetailState kind="conversation">
        <div className="m-auto space-y-2 text-center">
          <p className="font-semibold">
            <Trans>Conversation not found</Trans>
          </p>
          <Link to="/messages" className="text-sm text-accent-foreground hover:underline max-shell:hidden">
            <Trans>Back to messages</Trans>
          </Link>
        </div>
      </DetailState>
    );
  }
  const c = conversation.data;
  if (!c) return <DetailState kind="conversation"><div className="flex-1 p-4"><QueryState query={conversation} skeleton={<SkeletonList className="border-0" count={4} />} /></div></DetailState>;
  const others = c.participants.filter((p) => p.id !== me.data?.id);
  const other = c.kind === "dm" ? others[0] : undefined;
  // Admins and moderators cannot be blocked.
  const blockExempt = !!other?.staff;
  // Blocking is undone with one press, so it asks nothing.
  const blockThem = (actor: { id: string; displayName: string }) => {
    const name = actor.displayName;
    block.mutate({ actorId: actor.id }, { onSuccess: () => undoToast(t`Blocked ${name}`, () => unblock.mutateAsync({ actorId: actor.id })) });
  };
  const who = (
    <>
      <ConversationAvatar conversation={c} meId={me.data?.id} />
      <div className="min-w-0">
        <h2 className="flex min-w-0 items-center gap-1.5 text-body font-semibold">
          <span className="truncate">{conversationName(c, me.data?.id)}</span>
          {c.kind === "dm" && other?.kind === "agent" && <AgentBadge />}
        </h2>
        {c.kind === "group" && <p className="truncate text-meta text-muted-foreground">{formatList(c.participants.map((p) => p.displayName))}</p>}
        {other?.kind === "human" && <Presence actorId={other.id} />}
        {c.space && (
          <Link to="/spaces/$spaceId" params={{ spaceId: c.space.id }} className="text-meta text-muted-foreground hover:underline">
            <Trans>Open space</Trans>
          </Link>
        )}
      </div>
    </>
  );
  const header = (
    <div className="flex items-center gap-2 border-b px-3 py-2.5">
      <Link to="/messages" aria-label={t`Back`} className="-my-1 -ml-2 flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted shell:hidden">
        <ChevronLeft className="size-5" />
      </Link>
      {other ? (
        <Link to="/members/$actorId" params={{ actorId: other.id }} className="flex min-w-0 items-center gap-2.5 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {who}
        </Link>
      ) : (
        <div className="flex min-w-0 items-center gap-2.5">{who}</div>
      )}
      {c.kind !== "space" && (
        <div className="ml-auto">
          <Menu label={t`Conversation menu`} trigger={<MoreHorizontal className="size-4" />}>
            <MuteMenuItem conversation={c} onClick={() => toggleMute(c)} />
            {c.kind === "dm" && other && c.restriction === "blocked_by_you" && (
              <MenuItem onClick={() => unblock.mutate({ actorId: other.id })}>
                <Trans>Unblock</Trans>
              </MenuItem>
            )}
            {c.kind === "dm" && other && c.restriction !== "blocked_by_you" && !blockExempt && (
              <MenuItem danger hint={t`They won't be able to message you, and they won't be notified`} onClick={() => blockThem(other)}>
                <Trans>Block this person</Trans>
              </MenuItem>
            )}
            {c.kind === "dm" && other && (
              <MenuItem danger onClick={() => setReportingMember(true)}>
                <Trans>Report this person</Trans>
              </MenuItem>
            )}
            {c.kind === "group" && (
              <MenuItem danger onClick={async () => (await askToConfirm({ title: t`Leave this group message?`, action: t`Leave group` })) && leave.mutate({ roomId: c.id })}>
                <Trans>Leave group</Trans>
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
        <ConversationView
          conversation={c}
          meId={me.data?.id}
          onOpenThread={openThread}
          header={header}
          extraMenu={report.extraMenu}
          autoFocus={!thread && window.matchMedia("(min-width: 1024px)").matches}
        />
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

/** Whether the person in a DM is here now. */
function Presence({ actorId }: { actorId: string }) {
  const profile = useQuery({ ...orpc.members.profile.queryOptions({ input: { actorId } }), retry: false });
  const p = profile.data;
  return p && !p.actor.unclaimed ? <OnlineText online={p.online} /> : null;
}
