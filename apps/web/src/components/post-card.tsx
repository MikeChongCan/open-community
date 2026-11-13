import { EventDateBlock } from "@/components/events";
import { eventWhenIn, locationLabel } from "@/lib/events";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Bell, BellOff, Bookmark, BookmarkCheck, Clock, Hourglass, MessageCircle, MoreHorizontal, Pin, Sparkles, XCircle } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ActorAvatar, AgentBadge } from "@/components/actor";
import { ReportDialog } from "@/components/chat";
import { MemberHoverCard, MemberTags } from "@/components/members";
import { REVIEW_REASONS } from "@/components/moderation";
import { EditPollDialog, PollCard } from "@/components/poll";
import { AuthorTimeDialog, EditPostDialog, MovePostDialog, SlugDialog } from "@/components/post-dialogs";
import { ReactionBar } from "@/components/reactions";
import { Button } from "@/components/ui/button";
import { RichText } from "@/components/rich-text";
import { Attachments } from "@/components/uploads";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { toast, undoToast } from "@/components/ui/toast";
import { client, orpc } from "@/lib/api";
import { isBlockable } from "@terminus/client";
import { cn } from "@/lib/utils";
import { copyPostLink, formatFull, formatRelative, formatTime, type Post } from "@/lib/posts";

/**
 * Author avatar (level bottom-right, "via agent" bottom-left), name (hover card, link to the profile), the grey
 * Agent mark, member tags, time, and "发布于 某空间" in lists.
 */
export function AuthorLine({
  author,
  date,
  viaAgent,
  spaceId,
  editedAt,
}: {
  author: Post["author"];
  date: Date | null;
  viaAgent?: Post["viaAgent"];
  spaceId?: string;
  /** Changed by its author after it went out: "已编辑" (comments). */
  editedAt?: Date | null;
}) {
  const spaces = useQuery({ ...orpc.spaces.list.queryOptions(), enabled: !!spaceId });
  const space = spaceId ? spaces.data?.spaces.find((s) => s.id === spaceId) : undefined;
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <ActorAvatar actor={author} size={36} viaAgent={viaAgent} />
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm">
          <MemberHoverCard actorId={author.id} className="font-semibold">
            {author.displayName}
          </MemberHoverCard>
          {author.kind === "agent" && <AgentBadge />}
          <MemberTags tags={author.tags} />
        </div>
        <div className="flex flex-wrap items-center gap-x-1.5 text-meta text-muted-foreground">
          {date && <time dateTime={date.toISOString()} title={formatFull(date)}>{formatRelative(date)}</time>}
          {editedAt && (
            <>
              <span aria-hidden>·</span>
              <span title={`编辑于 ${formatFull(editedAt)}`}>已编辑</span>
            </>
          )}
          {space && (
            <>
              <span aria-hidden>·</span>
              <span>
                发布于{" "}
                <Link to="/spaces/$spaceId" params={{ spaceId: space.id }} className="hover:text-foreground hover:underline">
                  {space.name}
                </Link>
              </span>
            </>
          )}
          {viaAgent && (
            <>
              <span aria-hidden>·</span>
              <span>经由 {viaAgent.displayName} 代发</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Bookmark toggle ("收藏"), with undo; bookmarks are listed under the feed's "仅看收藏的帖子" filter. */
export function useBookmark(post: Pick<Post, "id" | "bookmarked">) {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.posts.key() }).then(() => queryClient.invalidateQueries({ queryKey: orpc.feed.key() }));
  const toggle = useMutation({
    mutationFn: (on: boolean) => (on ? client.posts.bookmark({ postId: post.id }) : client.posts.unbookmark({ postId: post.id })),
    onSuccess: (r) => {
      refresh();
      if (r.bookmarked) undoToast("已收藏", () => client.posts.unbookmark({ postId: post.id }).then(refresh));
      else toast({ message: "已取消收藏" });
    },
    onError: (e) => toast({ message: e.message, tone: "error" }),
  });
  return { toggle: () => toggle.mutate(!post.bookmarked), pending: toggle.isPending };
}

const Tag = ({ children }: { children: ReactNode }) => (
  <span className="inline-flex items-center gap-1 rounded-sm bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">{children}</span>
);

/**
 * A post in a list or on its page (design v0.4: 16px card, serif title). Display settings are honoured:
 * hidden author and time, hidden like count. The "更多" menu holds what the viewer may do with it.
 */
export function PostCard({ post, detail = false, showSpace = false }: { post: Post; detail?: boolean; /** "发布于 某空间" (feeds that mix spaces). */ showSpace?: boolean }) {
  const [cut, setCut] = useState(false);
  const queryClient = useQueryClient();
  const invalidatePost = () => queryClient.invalidateQueries({ queryKey: orpc.posts.get.key({ input: { postId: post.id } }) });
  const follow = useMutation(orpc.posts.follow.mutationOptions({ onSuccess: invalidatePost }));
  const unfollow = useMutation(orpc.posts.unfollow.mutationOptions({ onSuccess: invalidatePost }));
  // Moderators still see what is hidden from members, marked as hidden.
  const showAuthor = !post.authorHidden || post.canModerate;
  const showLikes = !post.likesHidden || post.canModerate;
  const bookmark = useBookmark(post);

  return (
    <article className="rounded-2xl border bg-card px-5 py-5 sm:px-7 sm:py-6">
      <ReviewBanner post={post} />
      <header className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1.5">
          {showAuthor && <AuthorLine author={post.author} date={post.publishedAt} viaAgent={post.viaAgent} spaceId={showSpace ? post.spaceId : undefined} />}
          <div className="flex flex-wrap gap-1.5">
            {post.pinnedAt && (
              <Tag>
                <Pin className="size-3" /> 已置顶
              </Tag>
            )}
            {post.status === "draft" && <Tag>草稿</Tag>}
            {post.status === "scheduled" && post.publishedAt && (
              <Tag>
                <Clock className="size-3" /> 定时 · {formatTime(post.publishedAt)}
              </Tag>
            )}
            {post.canModerate && post.authorHidden && <Tag>作者和时间已隐藏</Tag>}
            {post.canModerate && post.excludeFromFeed && <Tag>不进动态</Tag>}
            {post.topics.map((t) => (
              <span key={t.id} className="rounded-full border border-input px-2 py-0.5 text-xs text-muted-foreground">
                {t.name}
              </span>
            ))}
          </div>
        </div>
        <PostMenu post={post} detail={detail} />
      </header>
      {post.coverUrl && <img src={post.coverUrl} alt="" className="mb-4 aspect-[2/1] w-full rounded-xl bg-muted object-cover" />}
      {post.title &&
        (detail ? (
          <h1 className="mb-3 text-title sm:text-title-lg">{post.title}</h1>
        ) : (
          <Link
            to="/posts/$postId"
            params={{ postId: post.id }}
            className="mb-2 line-clamp-2 block font-heading text-title-sm hover:underline"
          >
            {post.title}
          </Link>
        ))}
      {post.event && !detail && (
        <Link to="/posts/$postId" params={{ postId: post.id }} className="mb-3 flex items-center gap-4 rounded-2xl border p-4 hover:bg-muted">
          <EventDateBlock event={{ startsAt: post.event.startsAt, series: null }} />
          <span className="min-w-0 flex-1 text-meta text-muted-foreground">{eventWhenIn(post.event, post.event.timezone)} · {locationLabel(post.event)}</span>
          {post.event.rsvp === "going" && <span className="shrink-0 rounded-md bg-success/10 px-2 py-1 text-xs font-medium text-success">已报名</span>}
        </Link>
      )}
      {detail && post.summaryAvailable && <SummaryBlock post={post} />}
      {detail ? (
        <RichText doc={post.body} />
      ) : (
        <>
          <RichText doc={post.body} media={false} clamp onCut={setCut} />
          {cut && (
            <Link to="/posts/$postId" params={{ postId: post.id }} className="mt-1 inline-block text-sm text-primary hover:underline">
              展开
            </Link>
          )}
          <Attachments doc={post.body} className="mt-3" preview />
        </>
      )}
      {post.poll && <PollCard post={post} />}
      {post.status !== "pending" && post.status !== "rejected" && (
        <footer className="mt-4 flex flex-wrap items-center gap-2">
          <ReactionBar subjectType="post" subjectId={post.id} reactions={post.reactions} showCounts={showLikes} />
          {post.likesHidden && post.canModerate && <span className="text-xs text-muted-foreground">（回应数已对成员隐藏）</span>}
          {(!post.commentsHidden || post.canModerate) && (
            <Button variant="ghost" size="sm" aria-label="评论" nativeButton={false} render={<Link to="/posts/$postId" params={{ postId: post.id }} />}>
              <MessageCircle /> {post.commentCount}
            </Button>
          )}
          {post.status === "published" && (
            <Button
              className={cn("text-muted-foreground", !detail && "ml-auto")}
              variant="ghost"
              size="sm"
              aria-label={post.bookmarked ? "取消收藏" : "收藏"}
              aria-pressed={post.bookmarked}
              disabled={bookmark.pending}
              onClick={bookmark.toggle}
            >
              {post.bookmarked ? <BookmarkCheck className="text-primary" /> : <Bookmark />}
            </Button>
          )}
          {/* Following: every new comment reaches the viewer (Following tab). Authors follow their own posts. */}
          {detail && post.status === "published" && (
            <Button
              className="ml-auto"
              variant={post.following ? "secondary" : "ghost"}
              size="sm"
              disabled={follow.isPending || unfollow.isPending}
              onClick={() => (post.following ? unfollow : follow).mutate({ postId: post.id })}
            >
              {post.following ? <BellOff /> : <Bell />} {post.following ? "取消关注" : "关注帖子"}
            </Button>
          )}
        </footer>
      )}
    </article>
  );
}

/**
 * "AI 摘要" (design v0.4, post detail): offered only for long posts or busy discussions; built from what every
 * reader sees (held and hidden comments never go in). Without a language model it is an extractive summary.
 */
function SummaryBlock({ post }: { post: Post }) {
  const [open, setOpen] = useState(false);
  const summary = useQuery({ ...orpc.posts.summary.queryOptions({ input: { postId: post.id } }), enabled: open, retry: false });
  if (!open) {
    return (
      <Button size="sm" variant="outline" className="mb-4" onClick={() => setOpen(true)}>
        <Sparkles /> AI 摘要
      </Button>
    );
  }
  return (
    <div className="mb-4 space-y-1.5 rounded-xl bg-sidebar px-4 py-3">
      <p className="flex items-center gap-1.5 text-meta font-medium text-muted-foreground">
        <Sparkles className="size-3.5" /> AI 摘要
        {summary.data && ` · 正文${summary.data.basedOn.comments ? `与 ${summary.data.basedOn.comments} 条评论` : ""}`}
        {summary.data && !summary.data.generated && " · 摘录"}
      </p>
      {summary.isLoading && <Skeleton className="h-10" />}
      {summary.error && <ErrorState error={summary.error} onRetry={() => summary.refetch()} />}
      {summary.data && <p className="text-body whitespace-pre-wrap">{summary.data.summary}</p>}
    </div>
  );
}

/**
 * Held posts, seen only by their author and moderators: why the post waits, or the moderator's note when it
 * was not approved (editing it asks for another review).
 */
function ReviewBanner({ post }: { post: Post }) {
  const review = post.review;
  if (!review || (post.status !== "pending" && post.status !== "rejected")) return null;
  const why = review.reasons.map((r) => REVIEW_REASONS[r]).join("、");
  if (post.status === "rejected") {
    return (
      <div role="status" className="mb-4 flex gap-2 rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
        <XCircle className="mt-0.5 size-4 shrink-0" />
        <div>
          <p className="font-medium">这篇帖子没有通过审核，只有你和管理员能看到。</p>
          {review.note && <p>原因：{review.note}</p>}
          {post.canEdit && <p className="text-meta opacity-80">修改后会重新提交审核。</p>}
        </div>
      </div>
    );
  }
  return (
    <div role="status" className="mb-4 flex gap-2 rounded-xl bg-muted px-4 py-3 text-sm">
      <Hourglass className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div>
        <p className="font-medium">等待审核</p>
        <p className="text-muted-foreground">管理员或版主通过后，其他人才能看到这篇帖子{why ? `（${why}）` : ""}。现在只有你和管理员、版主能看到。</p>
      </div>
    </div>
  );
}

type DialogKind = "edit" | "poll" | "move" | "authorTime" | "slug" | "report" | null;

/** The "更多" menu: by role (design: post more-menu board). Members copy the link; authors edit and delete; moderators get the rest. */
function PostMenu({ post, detail }: { post: Post; detail: boolean }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<DialogKind>(null);
  const me = useQuery(orpc.me.get.queryOptions());
  const opts = { onSuccess: () => queryClient.invalidateQueries(), onError: (e: Error) => toast({ message: e.message, tone: "error" }) };
  const moderate = useMutation(orpc.posts.moderate.mutationOptions(opts));
  const publish = useMutation(orpc.posts.publish.mutationOptions(opts));
  const remove = useMutation(
    orpc.posts.delete.mutationOptions({
      ...opts,
      onSuccess: () => {
        queryClient.invalidateQueries();
        if (detail) navigate({ to: "/spaces/$spaceId", params: { spaceId: post.spaceId } });
      },
    }),
  );
  const set = (patch: Omit<Parameters<typeof moderate.mutate>[0], "postId">) => moderate.mutate({ postId: post.id, ...patch });
  const bookmark = useBookmark(post);
  const follow = useMutation(orpc.posts.follow.mutationOptions(opts));
  const unfollow = useMutation(orpc.posts.unfollow.mutationOptions(opts));
  const block = useMutation(
    orpc.chat.block.mutationOptions({
      onSuccess: () => undoToast(`已屏蔽 ${post.author.displayName}`, () => client.chat.unblock({ actorId: post.author.id })),
      onError: (e) => toast({ message: e.message, tone: "error" }),
    }),
  );
  const isMine = me.data?.id === post.author.id;
  const close = (open: boolean) => !open && setDialog(null);

  return (
    <>
      <Menu label="更多" trigger={<MoreHorizontal className="size-4" />}>
        {post.status === "published" && <MenuItem onClick={bookmark.toggle}>{post.bookmarked ? "取消收藏" : "收藏"}</MenuItem>}
        {post.status === "published" && (
          <MenuItem hint={post.following ? undefined : "有新评论时通知你"} onClick={() => (post.following ? unfollow : follow).mutate({ postId: post.id })}>
            {post.following ? "取消关注" : "关注帖子"}
          </MenuItem>
        )}
        <MenuItem onClick={() => copyPostLink(post.id)?.then(() => toast({ message: "链接已复制" }))}>复制链接</MenuItem>
        {post.canEdit && <MenuItem onClick={() => setDialog("edit")}>编辑</MenuItem>}
        {post.canEdit && (
          <MenuItem hint={post.poll?.optionsLocked ? "已有人投票，选项已锁定" : undefined} onClick={() => setDialog("poll")}>
            {post.poll ? "编辑投票" : "添加投票"}
          </MenuItem>
        )}
        {post.canModerate && (
          <>
            {(post.status === "draft" || post.status === "scheduled") && <MenuItem onClick={() => publish.mutate({ postId: post.id })}>立即发布</MenuItem>}
            <MenuItem hint="空间内置顶" onClick={() => set({ pinned: !post.pinnedAt })}>
              {post.pinnedAt ? "取消置顶" : "置顶"}
            </MenuItem>
            <MenuItem hint="侧边栏「热门帖子」" onClick={() => set({ featured: !post.featuredAt })}>
              {post.featuredAt ? "从热门帖子移除" : "置顶到热门帖子"}
            </MenuItem>
            <MenuItem hint="保留评论和反应" onClick={() => setDialog("move")}>
              移动到其他空间
            </MenuItem>
            <MenuSeparator />
            <MenuItem hint={post.commentsClosed ? undefined : "已有评论保留，不能再评论"} onClick={() => set({ commentsClosed: !post.commentsClosed })}>
              {post.commentsClosed ? "重新开放评论" : "关闭评论"}
            </MenuItem>
            <MenuItem hint={post.commentsHidden ? undefined : "评论区整个对成员不可见"} onClick={() => set({ commentsHidden: !post.commentsHidden })}>
              {post.commentsHidden ? "显示评论" : "隐藏评论"}
            </MenuItem>
            <MenuItem onClick={() => set({ likesHidden: !post.likesHidden })}>{post.likesHidden ? "显示点赞数" : "隐藏点赞数"}</MenuItem>
            <MenuItem onClick={() => set({ authorHidden: !post.authorHidden })}>{post.authorHidden ? "显示作者和时间" : "隐藏作者和时间"}</MenuItem>
            <MenuItem hint="也不进摘要" onClick={() => set({ excludeFromFeed: !post.excludeFromFeed })}>
              {post.excludeFromFeed ? "重新进入动态" : "不进动态"}
            </MenuItem>
            <MenuSeparator />
            <MenuItem hint="迁移内容时使用" onClick={() => setDialog("authorTime")}>
              更换作者
            </MenuItem>
            {post.status === "published" && (
              <MenuItem hint="回填原始时间" onClick={() => setDialog("authorTime")}>
                修改发布时间
              </MenuItem>
            )}
            <MenuItem onClick={() => setDialog("slug")}>自定义链接</MenuItem>
          </>
        )}
        {me.data && !isMine && (
          <>
            <MenuSeparator />
            {me.data.kind === "human" && !post.canModerate && isBlockable(post.author) && (
              <MenuItem hint="对方不能再私信你，也不会收到提示" onClick={() => confirm(`屏蔽 ${post.author.displayName}？`) && block.mutate({ actorId: post.author.id })}>
                屏蔽作者
              </MenuItem>
            )}
            <MenuItem danger onClick={() => setDialog("report")}>
              举报帖子
            </MenuItem>
          </>
        )}
        {post.canEdit && (
          <>
            <MenuSeparator />
            <MenuItem danger onClick={() => confirm("确定删除这篇帖子？") && remove.mutate({ postId: post.id })}>
              删除帖子
            </MenuItem>
          </>
        )}
      </Menu>
      {dialog === "edit" && <EditPostDialog post={post} open onOpenChange={close} />}
      {dialog === "poll" && <EditPollDialog post={post} onClose={() => setDialog(null)} />}
      {dialog === "move" && <MovePostDialog post={post} open onOpenChange={close} />}
      {dialog === "authorTime" && <AuthorTimeDialog post={post} open onOpenChange={close} />}
      {dialog === "slug" && <SlugDialog post={post} open onOpenChange={close} />}
      {dialog === "report" && <ReportDialog subject={{ type: "post", id: post.id, label: "帖子" }} open onOpenChange={close} />}
    </>
  );
}
