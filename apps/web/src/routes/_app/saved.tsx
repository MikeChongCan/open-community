import { ActorAvatar } from "@/components/actor";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { Client } from "@terminus/client";
import { Bookmark, BookmarkX, CalendarDays, GraduationCap, MessageCircle, MoreHorizontal, NotebookText, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem } from "@/components/ui/menu";
import { EmptyState, QueryState, SkeletonList } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { client, orpc } from "@/lib/api";
import { formatFull, formatRelative } from "@/lib/posts";

type Item = Awaited<ReturnType<Client["bookmarks"]["list"]>>["items"][number];

const TABS = {
  all: { label: "全部", empty: "还没有收藏", hint: "在帖子、评论、活动和课时上点书签，之后都在这里。", icon: Bookmark },
  post: { label: "帖子", empty: "还没有收藏的帖子", hint: "在帖子下点书签图标，或在「更多」菜单里选「收藏」。", icon: NotebookText },
  comment: { label: "评论", empty: "还没有收藏的评论", hint: "在评论的「更多」菜单里选「收藏」，好评论不会被刷走。", icon: MessageCircle },
  event: { label: "活动", empty: "还没有收藏的活动", hint: "在活动页点书签，到时候不会错过。", icon: CalendarDays },
  lesson: { label: "课时", empty: "还没有收藏的课时", hint: "在课时页点书签，复习时从这里直接回来。", icon: GraduationCap },
} as const;
type Tab = keyof typeof TABS;
const KIND_ICON: Record<Item["kind"], LucideIcon> = { post: NotebookText, comment: MessageCircle, event: CalendarDays, lesson: GraduationCap };

export const Route = createFileRoute("/_app/saved")({
  validateSearch: (search: Record<string, unknown>): { type?: Exclude<Tab, "all"> } => ({
    type: typeof search.type === "string" && search.type !== "all" && search.type in TABS ? (search.type as Exclude<Tab, "all">) : undefined,
  }),
  component: Saved,
});

function Saved() {
  const { type = "all" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const list = useInfiniteQuery(
    orpc.bookmarks.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ type, limit: 20, cursor }),
      initialPageParam: undefined,
      getNextPageParam: (last) => last.nextCursor ?? undefined,
    }),
  );
  const remove = useMutation({
    mutationFn: (item: Item) => client.bookmarks.unsave({ kind: item.kind, id: item.subjectId }),
    onSuccess: async () => {
      await Promise.all([orpc.bookmarks, orpc.comments, orpc.events, orpc.courses, orpc.posts, orpc.feed].map((r) => queryClient.invalidateQueries({ queryKey: r.key() })));
      toast({ message: "已取消收藏" });
    },
    onError: (e) => toast({ message: e.message, tone: "error" }),
  });
  const empty = TABS[type];
  return (
    <div className="space-y-5">
      <h1 className="font-heading text-title">我的收藏</h1>
      <div className="flex flex-wrap gap-1" role="tablist">
        {(Object.keys(TABS) as Tab[]).map((t) => (
          <Button key={t} role="tab" aria-selected={type === t} size="sm" variant={type === t ? "secondary" : "ghost"} onClick={() => navigate({ search: { type: t === "all" ? undefined : t } })}>
            {TABS[t].label}
          </Button>
        ))}
      </div>
      <QueryState
        query={list}
        skeleton={<SkeletonList />}
        isEmpty={(d) => d.pages[0]?.items.length === 0}
        empty={<EmptyState icon={empty.icon} title={empty.empty} description={empty.hint} action={<Button size="sm" variant="outline" nativeButton={false} render={<Link to="/" />}>回到动态</Button>} />}
      >
        {(data) => (
          <>
            <div className="divide-y overflow-hidden rounded-2xl border">
              {data.pages.flatMap((p) => p.items).map((item) => (
                <SavedRow key={item.id} item={item} onRemove={() => remove.mutate(item)} />
              ))}
            </div>
            {list.hasNextPage && (
              <div className="flex justify-center">
                <Button variant="outline" size="sm" disabled={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>
                  {list.isFetchingNextPage ? "加载中…" : "加载更多"}
                </Button>
              </div>
            )}
          </>
        )}
      </QueryState>
    </div>
  );
}

function SavedRow({ item, onRemove }: { item: Item; onRemove: () => void }) {
  const Icon = KIND_ICON[item.kind];
  const body = (
    <>
      {item.author ? <ActorAvatar actor={item.author} size={36} /> : <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-muted text-muted-foreground">
        <Icon className="size-4" aria-hidden />
      </span>}
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="block truncate text-body font-medium">{item.kind === "comment" ? `评论于「${item.title}」` : item.title}</span>
        {item.excerpt && item.kind !== "event" && <span className="line-clamp-2 whitespace-pre-line text-sm text-muted-foreground">{item.excerpt}</span>}
        <span className="block text-xs text-muted-foreground">
          {item.spaceName} · {item.kind === "event" && item.startsAt ? `${formatFull(item.startsAt)} 开始` : `收藏于 ${formatRelative(item.createdAt)}`}
        </span>
      </span>
    </>
  );
  const className = "flex min-w-0 flex-1 items-start gap-3 px-4 py-3.5 hover:bg-muted/50";
  return (
    <div className="flex items-center">
      {item.kind === "lesson" ? (
        <Link to="/lessons/$lessonId" params={{ lessonId: item.subjectId }} className={className}>
          {body}
        </Link>
      ) : item.kind === "event" ? (
        <Link to="/events/$eventId" params={{ eventId: item.subjectId }} className={className}>
          {body}
        </Link>
      ) : (
        <Link to="/posts/$postId" params={{ postId: item.postId! }} hash={item.kind === "comment" ? `comment-${item.subjectId}` : undefined} className={className}>
          {body}
        </Link>
      )}
      <span className="pr-2">
        <Menu label="收藏操作" trigger={<MoreHorizontal className="size-4" />}>
          <MenuItem danger onClick={onRemove}>
            <span className="flex items-center gap-2">
              <BookmarkX className="size-4" />
              取消收藏
            </span>
          </MenuItem>
        </Menu>
      </span>
    </div>
  );
}
