import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { flatPages, pageOptions } from "@terminus/client";
import { createFileRoute, Link, Navigate, useNavigate } from "@tanstack/react-router";
import { FileClock, MessageSquarePlus, Settings } from "lucide-react";
import { useState } from "react";
import { ConversationView, ThreadPanel, useReportMessage } from "@/components/chat";
import { Composer } from "@/components/composer";
import { EventsView } from "@/components/events";
import { levelUnlockText } from "@/components/levels";
import { PostCard } from "@/components/post-card";
import { RestrictedAction } from "@/components/restricted-action";
import { SpaceSettingsDialog } from "@/components/space-settings";
import { TopicChips } from "@/components/topic-picker";
import { inputClass, selectClass } from "@/components/ui/input";
import { LoadMore } from "@/components/ui/load-more";
import { EmptyState, ErrorState, NotFound, QueryState, Skeleton, SkeletonList } from "@/components/ui/states";
import { cn } from "@/lib/utils";
import { errorCode, orpc } from "@/lib/api";
import { POST_SORTS, type PostSort } from "@/lib/posts";

export const Route = createFileRoute("/_app/spaces/$spaceId")({ component: Space });

type Detail = NonNullable<ReturnType<typeof useSpace>["data"]>;
const useSpace = (spaceId: string) => useQuery({ ...orpc.spaces.get.queryOptions({ input: { spaceId } }), retry: false });

function Space() {
  const { spaceId } = Route.useParams();
  const queryClient = useQueryClient();
  const me = useQuery(orpc.me.get.queryOptions());
  const space = useSpace(spaceId);
  const [sort, setSort] = useState<PostSort | undefined>();
  const [topicId, setTopicId] = useState<string | undefined>();
  // Moderators switch between published posts and their drafts / scheduled posts.
  const [status, setStatus] = useState<"draft" | "scheduled" | undefined>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const canView = !!space.data?.canView;
  // Event spaces list their events (with a calendar) instead of a feed of posts.
  const isPostSpace = space.data?.type === "posts";
  const isEventSpace = space.data?.type === "events";
  const posts = useInfiniteQuery({ ...orpc.posts.list.infiniteOptions({ input: (cursor) => ({ spaceId, limit: 20, sort, topicId, status, cursor }), ...pageOptions, select: flatPages }), enabled: canView && isPostSpace });
  const topics = useQuery({ ...orpc.topics.list.queryOptions({ input: { spaceId } }), enabled: canView && isPostSpace });
  const join = useMutation(orpc.spaces.join.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const navigate = useNavigate();

  // Secret spaces (and deleted or unknown ones) look the same to non-members: not found.
  if (space.isError) return errorCode(space.error) === "NOT_FOUND" || errorCode(space.error) === "FORBIDDEN" ? <NotFound /> : <ErrorState error={space.error} onRetry={() => space.refetch()} />;
  if (!space.data) return <SpaceSkeleton />;
  const s = space.data;
  // Course spaces open as courses.
  if (s.type === "course") return <Navigate to="/courses/$courseId" params={{ courseId: s.id }} replace />;
  const isAdmin = me.data?.role === "admin";
  const canChooseSort = s.postSettings.membersCanChooseSort || s.canModerate;

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <div className="flex items-start justify-between gap-2">
          <h1 className="font-heading text-title">
            {s.emoji} {s.name}
          </h1>
          {(isAdmin || s.canModerate) && (
            <button type="button" aria-label="空间设置" className="rounded-md p-2 text-muted-foreground hover:bg-muted" onClick={() => setSettingsOpen(true)}>
              <Settings className="size-4" />
            </button>
          )}
        </div>
        {s.description && <p className="text-sm whitespace-pre-line text-muted-foreground">{s.description}</p>}
        <p className="text-meta text-muted-foreground">
          {s.memberCount} 位成员{s.visibility === "private" && " · 私密空间"}
          {s.visibility === "secret" && " · 秘密空间"}
          {s.isMember && " · 已加入"}
        </p>
      </div>

      {s.lock && <LockScreen space={s} />}
      {s.canView && !s.isMember && (
        <RestrictedAction
          title="你还没有加入这个空间"
          reason={s.type === "chat" ? "可以先看看，加入后才能发消息。" : "可以先看看，加入后才能发帖和评论。"}
          blocked={s.type === "chat" ? "发消息" : "发帖"}
          action={{ label: "加入空间", onClick: () => join.mutate({ spaceId }), disabled: join.isPending }}
        />
      )}
      {s.canPost && s.isMember && isPostSpace && <Composer space={s} />}
      {s.levelLock && s.isMember && (isPostSpace || isEventSpace) && (
        <RestrictedAction
          title={levelUnlockText(s.levelLock.requiredLevel) + "发帖"}
          reason={`你现在是第 ${s.levelLock.level} 级。成员给你的帖子和评论点赞可以升级；在这里可以先看帖和评论。`}
          blocked="发帖"
          action={{ label: "看看怎么升级", onClick: () => navigate({ to: "/leaderboard" }) }}
        />
      )}
      {s.canWrite && s.isMember && isPostSpace && !s.canPost && !s.levelLock && <p className="text-sm text-muted-foreground">这是公告空间，只有管理员和版主发帖，你可以在帖子下评论。</p>}
      {canView && isPostSpace && (
        <div className="space-y-3">
          {!!topics.data?.items.length && !status && (
            <TopicChips topics={topics.data.items} selected={topicId ? [topicId] : []} onChange={(ids) => setTopicId(ids[0])} />
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {s.canModerate ? (
              <div className="flex gap-1 text-sm" role="tablist">
                {([undefined, "draft", "scheduled"] as const).map((v) => (
                  <button
                    key={v ?? "published"}
                    type="button"
                    role="tab"
                    aria-selected={status === v}
                    className={cn("rounded-md px-2.5 py-1", status === v ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground hover:bg-muted")}
                    onClick={() => setStatus(v)}
                  >
                    {v === "draft" ? "草稿" : v === "scheduled" ? "定时发布" : "已发布"}
                  </button>
                ))}
              </div>
            ) : (
              <span />
            )}
            {canChooseSort && !status ? (
              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                排序
                <select
                  className={selectClass}
                  value={posts.data?.sort ?? sort ?? s.postSettings.defaultSort}
                  onChange={(e) => setSort(e.target.value as PostSort)}
                >
                  {Object.entries(POST_SORTS).map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              posts.data && !status && <span className="text-sm text-muted-foreground">按{POST_SORTS[posts.data.sort]}</span>
            )}
          </div>
        </div>
      )}
      {canView && s.type === "chat" && <ChatSpace spaceId={s.id} meId={me.data?.id} />}
      {canView && isEventSpace && <EventsView spaceId={s.id} canCreate={s.canPost && s.isMember} />}
      {canView && isPostSpace && (
        <QueryState
          query={posts}
          skeleton={<SkeletonList variant="cards" count={2} />}
          isEmpty={(d) => d.items.length === 0}
          empty={
            <EmptyState
              icon={status ? FileClock : MessageSquarePlus}
              title={status === "draft" ? "没有草稿" : status === "scheduled" ? "没有定时发布的帖子" : "这里还没有帖子"}
              description={status ? undefined : s.canPost && s.isMember ? "写下第一篇，大家的讨论从这里开始。" : "有新帖子时会出现在这里。"}
            />
          }
        >
          {(data) => (
            <div className="space-y-7">
              {data.items.map((post) => (
                <PostCard key={post.id} post={post} />
              ))}
              <LoadMore query={posts} />
            </div>
          )}
        </QueryState>
      )}
      {settingsOpen && <SpaceSettingsDialog space={s} isAdmin={isAdmin} open onOpenChange={setSettingsOpen} />}
    </div>
  );
}

/** A chat space: its conversation, with a thread taking its place while open. */
function ChatSpace({ spaceId, meId }: { spaceId: string; meId?: string }) {
  const room = useQuery(orpc.chat.spaceRoom.queryOptions({ input: { spaceId } }));
  const [thread, setThread] = useState<string>();
  const report = useReportMessage(meId);
  if (room.error) return <ErrorState error={room.error} onRetry={() => room.refetch()} />;
  if (!room.data) return <Skeleton className="h-96 rounded-2xl" />;
  return (
    <div className="h-[calc(100dvh-14rem)] min-h-96 overflow-hidden rounded-2xl border">
      {thread ? (
        <ThreadPanel conversation={room.data} messageId={thread} onClose={() => setThread(undefined)} extraMenu={report.extraMenu} />
      ) : (
        <ConversationView conversation={room.data} meId={meId} onOpenThread={setThread} extraMenu={report.extraMenu} />
      )}
      {report.dialog}
    </div>
  );
}

function SpaceSkeleton() {
  return (
    <div className="space-y-6" aria-busy aria-label="加载中">
      <div className="space-y-2">
        <Skeleton className="h-9 w-1/2" />
        <Skeleton className="h-4 w-2/3" />
      </div>
      <SkeletonList variant="cards" count={2} />
    </div>
  );
}

const day = (d: Date) => d.toLocaleDateString("zh-CN", { month: "long", day: "numeric" });

/**
 * Lock screen of a private space for non-members: the description above, then one way forward —
 * ask to join (or the request's state), or contact an admin when the space takes no requests.
 * Paid access will be a further option once paid tiers exist.
 */
function LockScreen({ space }: { space: Detail }) {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState("");
  const invalidate = () => queryClient.invalidateQueries();
  const ask = useMutation(orpc.spaces.requestJoin.mutationOptions({ onSuccess: invalidate }));
  const withdraw = useMutation(orpc.spaces.withdrawJoinRequest.mutationOptions({ onSuccess: invalidate }));
  const lock = space.lock!;
  const request = lock.request;
  const admins = lock.contacts.map((c) => c.displayName).join("、") || "管理员";

  if (lock.joinMode === "contact_admin") {
    return <RestrictedAction title={`${space.name}是私密空间`} reason={`这个空间不接受申请。请联系 ${admins} 把你加进来。`} blocked="查看内容" />;
  }
  if (request?.status === "pending") {
    return (
      <RestrictedAction
        title="申请已提交"
        reason={`你在 ${day(request.createdAt)} 申请了加入，${admins} 处理后结果会发到通知。`}
        blocked="申请中"
        action={{ label: "撤回申请", onClick: () => withdraw.mutate({ spaceId: space.id }), disabled: withdraw.isPending }}
      />
    );
  }
  const waitUntil = request?.status === "rejected" ? request.reapplyAfter : null;
  if (request?.status === "rejected" && (!waitUntil || waitUntil > new Date())) {
    return (
      <RestrictedAction
        title="上次申请未通过"
        reason={`${request.reviewNote ? `管理员说明：${request.reviewNote}。` : ""}${waitUntil ? `${day(waitUntil)} 之后可以再次申请。` : "不能再次申请。"}`}
        blocked="申请加入"
      />
    );
  }
  return (
    <RestrictedAction
      title={`${space.name}是私密空间`}
      reason="加入后才能看到讨论。管理员会看到你的申请理由。"
      blocked="查看内容"
      action={{ label: "申请加入", onClick: () => ask.mutate({ spaceId: space.id, message: message || undefined }), disabled: ask.isPending }}
    >
      <textarea
        className={inputClass}
        rows={2}
        maxLength={1000}
        placeholder="想对管理员说的话（可选）"
        value={message}
        onChange={(e) => setMessage(e.target.value)}
      />
      {ask.error && <p className="text-sm text-destructive">{ask.error.message}</p>}
    </RestrictedAction>
  );
}

