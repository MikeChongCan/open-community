import { ActorAvatar } from "@/components/actor";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { titleText, type Client } from "@terminus/client";
import { Bookmark, BookmarkX, CalendarDays, GraduationCap, MessageCircle, MessagesSquare, MoreHorizontal, NotebookText, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHead } from "@/components/ui/page-head";
import { Menu, MenuItem } from "@/components/ui/menu";
import { EmptyState, QueryState, SkeletonList } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { client, orpc } from "@/lib/api";
import { formatFull, formatRelative } from "@/lib/posts";
import { LoadMore } from "@/components/ui/load-more";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";

type Item = Awaited<ReturnType<Client["bookmarks"]["list"]>>["items"][number];

const TABS = {
  all: { label: msg({ message: "All", context: "saved filter" }), empty: msg`Nothing saved yet`, hint: msg`Bookmark posts, comments, events, lessons and chat messages, and you'll find them all here.`, icon: Bookmark },
  post: { label: msg`Posts`, empty: msg`No saved posts yet`, hint: msg`Tap the bookmark icon under a post, or choose Save in its More menu.`, icon: NotebookText },
  comment: { label: msg`Comments`, empty: msg`No saved comments yet`, hint: msg`Choose Save in a comment's More menu so good comments don't get buried.`, icon: MessageCircle },
  event: { label: msg`Events`, empty: msg`No saved events yet`, hint: msg`Bookmark an event on its page so you don't miss it.`, icon: CalendarDays },
  lesson: { label: msg`Lessons`, empty: msg`No saved lessons yet`, hint: msg`Bookmark a lesson on its page to come straight back when you review.`, icon: GraduationCap },
  message: { label: msg`Messages`, empty: msg`No saved messages yet`, hint: msg`Choose Save in a chat message's More menu so important messages don't get buried.`, icon: MessagesSquare },
};
type Tab = keyof typeof TABS;
const KIND_ICON: Record<Item["kind"], LucideIcon> = { post: NotebookText, comment: MessageCircle, event: CalendarDays, lesson: GraduationCap, message: MessagesSquare };

export const Route = createFileRoute("/_app/saved")({
  validateSearch: (search: Record<string, unknown>): { type?: Exclude<Tab, "all"> } => ({
    type: typeof search.type === "string" && search.type !== "all" && search.type in TABS ? (search.type as Exclude<Tab, "all">) : undefined,
  }),
  component: Saved,
});

function Saved() {
  const { t } = useLingui();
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
      await Promise.all([orpc.bookmarks, orpc.comments, orpc.events, orpc.courses, orpc.posts, orpc.feed, orpc.chat].map((r) => queryClient.invalidateQueries({ queryKey: r.key() })));
      toast({ message: t`Removed from saved` });
    },
    onError: (e) => toast({ message: e.message, tone: "error" }),
  });
  const empty = TABS[type];
  return (
    <div className="space-y-5">
      <PageHead
        title={<Trans>Saved</Trans>}
        tabs={(Object.keys(TABS) as Tab[]).map((k) => (
          <Button key={k} role="tab" aria-selected={type === k} size="sm" variant={type === k ? "selected" : "ghost"} onClick={() => navigate({ search: { type: k === "all" ? undefined : k } })}>
            {t(TABS[k].label)}
          </Button>
        ))}
      />
      <QueryState
        query={list}
        skeleton={<SkeletonList />}
        isEmpty={(d) => d.pages[0]?.items.length === 0}
        empty={<EmptyState icon={empty.icon} title={t(empty.empty)}
            description={t(empty.hint)}
            action={
              <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/" />}>
                <Trans>Back to feed</Trans>
              </Button>
            } />}
      >
        {(data) => (
          <>
            <div className="divide-y overflow-hidden rounded-xl border">
              {data.pages.flatMap((p) => p.items).map((item) => (
                <SavedRow key={item.id} item={item} onRemove={() => remove.mutate(item)} />
              ))}
            </div>
            <LoadMore query={list} />
          </>
        )}
      </QueryState>
    </div>
  );
}

function SavedRow({ item, onRemove }: { item: Item; onRemove: () => void }) {
  const { t } = useLingui();
  const title = item.title && titleText(item.title);
  const author = item.author?.displayName ?? t`Message`;
  const space = item.kind === "message" ? (item.spaceId ? t`Chat space` : t`Direct message`) : item.spaceName;
  const start = item.startsAt ? formatFull(item.startsAt) : "";
  const saved = formatRelative(item.createdAt);
  const Icon = KIND_ICON[item.kind];
  const body = (
    <>
      {item.author ? <ActorAvatar actor={item.author} size={36} /> : <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        <Icon className="size-4" aria-hidden />
      </span>}
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="block truncate text-body font-medium">
          {item.kind === "comment" ? t`Comment on "${title}"` : item.kind === "message" ? `${author} · ${title}` : title}
        </span>
        {item.excerpt && item.kind !== "event" && <span className="line-clamp-2 whitespace-pre-line text-sm text-muted-foreground">{item.excerpt}</span>}
        <span className="block text-meta text-muted-foreground">
          {space} · {item.kind === "event" && item.startsAt ? t`Starts ${start}` : t`Saved ${saved}`}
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
      ) : item.kind === "message" ? (
        <Link to="/messages/$roomId" params={{ roomId: item.roomId! }} search={{ thread: item.threadId ?? undefined }} className={className}>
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
        <Menu label={t`Saved item actions`} trigger={<MoreHorizontal className="size-4" />}>
          <MenuItem danger onClick={onRemove}>
            <span className="flex items-center gap-2">
              <BookmarkX className="size-4 shrink-0" />
              <Trans>Remove from saved</Trans>
            </span>
          </MenuItem>
        </Menu>
      </span>
    </div>
  );
}
