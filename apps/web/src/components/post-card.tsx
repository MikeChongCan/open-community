import { AiAnswer } from "@/components/ai-answer";
import { EventDateBlock } from "@/components/events";
import { eventWhen, locationLabel } from "@/lib/events";
import { t } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Bookmark, BookmarkCheck, Clock, Hourglass, MessageCircle, MoreHorizontal, Pin, Share2, Sparkles, ThumbsUp, XCircle } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ActorAvatar, AgentBadge } from "@/components/actor";
import { ReportDialog } from "@/components/chat";
import { MemberHoverCard, MemberTags } from "@/components/members";
import { REVIEW_REASONS } from "@/components/moderation";
import { EditPollDialog, PollCard } from "@/components/poll";
import { AuthorTimeDialog, EditPostDialog, MovePostDialog, SlugDialog } from "@/components/post-dialogs";
import { useLikePop, useReactionSet } from "@/components/reactions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RichText } from "@/components/rich-text";
import { FeedMedia, PostPicture } from "@/components/uploads";
import { feedCardClass, Skeleton, QueryState } from "@/components/ui/states";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { toast, undoToast } from "@/components/ui/toast";
import { client, orpc } from "@/lib/api";
import { intlTag, isBlockable, postExcerpt, previewText, titleText, visibleMeta } from "@terminus/client";
import { cn } from "@/lib/utils";
import { copyPostLink, formatFull, formatRelative, lastCommentAt, type Post } from "@/lib/posts";
import { postsChanged } from "@/lib/refresh";
import { textActionClass } from "@/components/ui/text-action";
import { useScrolledPast } from "@/lib/scroll";
import { useFollowPost, useReact, useSetSaved } from "@/lib/toggles";
import { askToConfirm } from "@/components/ui/confirm-dialog";

/**
 * Who, then where and when (design system §5). Line 1: the person, and at most one of their tags. Line 2, quiet:
 * space · topics · time · pinned. Without an author (hidden from members) only the second line stays.
 */
export function AuthorLine({
  author,
  date,
  viaAgent,
  spaceId,
  topics = [],
  pinned,
  editedAt,
  lastComment,
}: {
  author: Post["author"];
  date: Date | null;
  /** In a list ordered by activity: when someone last commented, in place of the post's date. */
  lastComment?: Date | null;
  viaAgent?: Post["viaAgent"];
  spaceId?: string;
  topics?: Post["topics"];
  pinned?: boolean;
  /** Changed by its author after it went out: "Edited" (comments). */
  editedAt?: Date | null;
}) {
  const spaces = useQuery({ ...orpc.spaces.list.queryOptions(), enabled: !!spaceId });
  const space = spaceId ? spaces.data?.spaces.find((s) => s.id === spaceId) : undefined;
  const { t } = useLingui();
  const editedOn = editedAt ? formatFull(editedAt) : "";
  const agentName = viaAgent?.displayName;
  const facts: [string, ReactNode][] = [];
  if (space)
    facts.push([
      "space",
      <Link to="/spaces/$spaceId" params={{ spaceId: space.id }} className={cn("inline-flex min-h-6 min-w-0 items-center rounded-sm font-medium wrap-anywhere text-foreground/80 hover:underline", focusRing)}>
        {space.name}
      </Link>,
    ]);
  for (const topic of topics) facts.push([topic.id, topic.name]);
  if (author && lastComment) {
    const when = formatRelative(lastComment);
    facts.push(["date", <time dateTime={lastComment.toISOString()} title={formatFull(lastComment)}>{t`Last comment ${when}`}</time>]);
  } else if (author && date) facts.push(["date", <time dateTime={date.toISOString()} title={formatFull(date)}>{formatRelative(date)}</time>]);
  if (editedAt) facts.push(["edited", <span title={t`Edited ${editedOn}`}><Trans>Edited</Trans></span>]);
  if (author && viaAgent) facts.push(["via", <Trans>via {agentName}</Trans>]);
  if (pinned)
    facts.push([
      "pinned",
      <span className="inline-flex items-center gap-1">
        <Pin className="size-3.5 shrink-0" aria-hidden /> <Trans>Pinned</Trans>
      </span>,
    ]);
  const meta = facts.length > 0 && (
    <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-meta text-muted-foreground">
      {facts.map(([key, fact]) => (
        <span key={key} className="inline-flex min-h-5 min-w-0 items-center gap-1.5 wrap-anywhere not-last:after:content-['·']">
          {fact}
        </span>
      ))}
    </p>
  );
  if (!author) return meta || null;
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <ActorAvatar actor={author} size={36} viaAgent={viaAgent} />
      <div className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-sm">
          <MemberHoverCard actorId={author.id} className="inline-flex min-h-6 min-w-0 items-center font-semibold wrap-anywhere">
            {author.displayName}
          </MemberHoverCard>
          {author.kind === "agent" && <AgentBadge />}
          <MemberTags tags={author.tags} max={1} />
        </div>
        {meta}
      </div>
    </div>
  );
}

/**
 * Feed excerpt: at most three 24px lines. The text is the post link; "Read more" sits 8px below whenever text is cut,
 * by the excerpt's own length or, at this width, by the third line.
 */
function Excerpt({ text, shortened, postId }: { text: string; shortened: boolean; postId: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [clamped, setClamped] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setClamped(el.scrollHeight > el.clientHeight + 1);
    measure();
    // Another width wraps the lines anew, and so does the font once it has loaded.
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    void document.fonts.ready.then(measure);
    return () => observer.disconnect();
  }, [text]);
  if (!text) return null;
  return (
    <>
      <p ref={ref} className="line-clamp-3 text-body wrap-anywhere text-foreground">
        <Link to="/posts/$postId" params={{ postId }} className={cn("rounded-sm hover:underline", focusRing)}>
          {text}
        </Link>
      </p>
      {(shortened || clamped) && (
        <Link to="/posts/$postId" params={{ postId }} className={cn("mt-2 inline-flex min-h-6 items-center text-sm", textActionClass)}>
          <Trans>Read more</Trans>
        </Link>
      )}
    </>
  );
}


/** 2px ring, 2px offset. Matches the shell controls. */
const focusRing = "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

const Tag = ({ children }: { children: ReactNode }) => <Badge className="min-w-0 shrink whitespace-normal wrap-anywhere">{children}</Badge>;

/** Like and Comment are buttons: ink a step above the metadata beside them, and a surface under the pointer. */
const reactionClass = "justify-start text-foreground/80 hover:bg-foreground/8 hover:text-foreground";

/**
 * Feed "Like": the community's like reaction (same toggle as the reaction bar), with the post's reaction count beside
 * the thumb. Blue only when the viewer gave it. It answers the press at once and never waits disabled.
 */
function FeedLike({ post, count }: { post: Post; count: number }) {
  const { t } = useLingui();
  const set = useReactionSet();
  const react = useReact("post", post.id);
  const enabled = set.data?.reactions.filter((r) => r.enabled);
  const primary = enabled?.find((r) => r.key === "like") ?? enabled?.[0] ?? (set.data ? undefined : { emoji: "👍", label: t({ message: "Like", context: "reaction" }) });
  const mine = primary ? post.reactions.find((r) => r.emoji === primary.emoji) : undefined;
  const on = !!mine?.reactedByMe;
  const pop = useLikePop(on);
  const label = primary?.label ?? t({ message: "Like", context: "reaction" });
  return (
    <Button
      variant="ghost"
      size="touch"
      className={cn(reactionClass, focusRing, on && "text-primary hover:text-primary")}
      title={label}
      aria-pressed={on}
      disabled={!primary}
      onClick={() => {
        if (!primary) return;
        pop.arm();
        void react(primary.emoji, !on);
      }}
    >
      <ThumbsUp className={cn("size-[18px]", on && "fill-current", pop.className)} onAnimationEnd={pop.done} />
      <span className="sr-only">{label}</span>
      {count > 0 && <span className="tabular-nums">{count}</span>}
    </Button>
  );
}

/**
 * One 44px row everywhere: thumb and count, bubble and count, the icons in line with the text above, and at the right
 * end when someone last spoke. A zero is not shown: it is also what members see when comments are hidden, so it never
 * leaks anything. Comment goes to the box where one writes.
 */
function PostEngagement({ post, lastComment, onComment }: { post: Post; lastComment: Date | null; /** On the post's page: focus the box that is already there. */ onComment?: () => void }) {
  const { t } = useLingui();
  const { likes, comments, membersSee } = visibleMeta(post);
  const when = lastComment ? formatRelative(lastComment) : "";
  return (
    <>
      <footer className="mt-2 -ml-3 flex min-h-11 flex-wrap items-center gap-1">
        {/* Hidden likes show nothing: a "0" would be false. */}
        <FeedLike post={post} count={likes ?? 0} />
        {comments !== null && (
          <Button
            variant="ghost"
            size="touch"
            className={cn(reactionClass, focusRing)}
            title={t`Comment`}
            {...(onComment ? { onClick: onComment } : { nativeButton: false, render: <Link to="/posts/$postId" params={{ postId: post.id }} hash="write" /> })}
          >
            <MessageCircle className="size-[18px]" />
            <span className="sr-only">
              <Trans>Comment</Trans>
            </span>
            {comments > 0 && <span className="tabular-nums">{comments}</span>}
          </Button>
        )}
        {lastComment && (
          <Link to="/posts/$postId" params={{ postId: post.id }} hash="comments" className={cn("ml-auto inline-flex min-h-6 min-w-0 items-center rounded-sm text-meta text-muted-foreground hover:underline", focusRing)}>
            <Trans>Last comment {when}</Trans>
          </Link>
        )}
      </footer>
      {!membersSee.likes && likes !== null && (
        <p className="text-meta text-muted-foreground">
          <Trans>(Reaction counts hidden from members)</Trans>
        </p>
      )}
    </>
  );
}

/**
 * Who has been answering, under a card in a list: the faces, the latest reply in one line, and when. It goes to the
 * comments, and says nothing the bubble's count already does.
 */
function DiscussionLine({ postId, discussion: { people, lastReply } }: { postId: string; discussion: NonNullable<Post["discussion"]> }) {
  const name = lastReply.author.displayName;
  const excerpt = lastReply.excerpt;
  const who = <span className="font-medium text-foreground/80">{name}</span>;
  return (
    <Link to="/posts/$postId" params={{ postId }} hash="comments" className={cn("group flex min-h-8 min-w-0 items-center gap-2 rounded-sm text-meta text-muted-foreground max-sm:flex-wrap max-sm:gap-y-1", focusRing)}>
      <span className="flex shrink-0 -space-x-1">
        {people.map((person) => (
          <ActorAvatar key={person.id} actor={person} size={24} className="rounded-full ring-2 ring-background lg:ring-card" />
        ))}
      </span>
      {/* A phone has no room for the reply beside its author: it takes a line of its own below. */}
      <span className="min-w-0 flex-1 truncate group-hover:underline sm:hidden">
        <Trans>{who} replied</Trans>
      </span>
      <span className="min-w-0 flex-1 truncate group-hover:underline max-sm:hidden">
        {excerpt ? (
          <>
            <Trans>{who} replied:</Trans> {excerpt}
          </>
        ) : (
          <Trans>{who} replied</Trans>
        )}
      </span>
      <time className="shrink-0" dateTime={lastReply.createdAt.toISOString()} title={formatFull(lastReply.createdAt)}>
        {formatRelative(lastReply.createdAt)}
      </time>
      {excerpt && <span className="basis-full truncate text-foreground/80 group-hover:underline sm:hidden">{excerpt}</span>}
    </Link>
  );
}

/** The event under a feed post. */
function FeedEvent({ postId, event }: { postId: string; event: NonNullable<Post["event"]> }) {
  return (
    <Link to="/posts/$postId" params={{ postId }} className={cn("mt-3 flex min-h-6 flex-wrap items-center gap-4 rounded-xl border p-4 hover:bg-muted", focusRing)}>
      <EventDateBlock event={{ startsAt: event.startsAt, series: null }} />
      <span className="min-w-40 flex-1 text-meta wrap-anywhere text-muted-foreground">
        <span className="font-medium text-foreground">{eventWhen(event)}</span> · {locationLabel(event)}
      </span>
      {event.rsvp === "going" && (
        <Badge tone="success" className="ml-auto">
          <Trans context="rsvp">Going</Trans>
        </Badge>
      )}
    </Link>
  );
}

/**
 * Share (copies the link), bookmark, then the one ⋯ menu, 8px apart: the same three 32px icon buttons on a feed card
 * and on the post's page. Below 640px only the ⋯ is drawn, at 44px; Save and Copy link stay in that menu.
 */
function PostActionCluster({ post, detail }: { post: Post; detail: boolean }) {
  const { t } = useLingui();
  const setSaved = useSetSaved("post", post.id);
  const published = post.status === "published";
  return (
    <div className="flex shrink-0 items-center gap-2">
      {published && (
        <>
          <Button
            variant="ghost"
            size="icon-sm"
            className={cn("hidden text-muted-foreground sm:inline-flex", focusRing)}
            aria-label={t`Share`}
            title={t`Share`}
            onClick={() => {
              void copyPostLink(post.id)?.then(() => toast({ message: t`Link copied` }));
            }}
          >
            <Share2 className="size-[18px]" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            className={cn("hidden text-muted-foreground sm:inline-flex", focusRing)}
            aria-label={post.bookmarked ? t`Unsave` : t({ message: "Save", context: "bookmark" })}
            aria-pressed={post.bookmarked}
            onClick={() => void setSaved(!post.bookmarked)}
          >
            {post.bookmarked ? <BookmarkCheck className="size-[18px] text-primary" /> : <Bookmark className="size-[18px]" />}
          </Button>
        </>
      )}
      {/* Menu sizes its own trigger at 32px. Phones get 44px; dialogs portal out. */}
      <span className="inline-flex max-sm:[&_button]:size-11">
        <PostMenu post={post} detail={detail} />
      </span>
    </div>
  );
}

/** Opening a post reads what was waiting about it, wherever it was opened from; a new comment while there, too. */
function useReadOnOpen(post: Post, open: boolean) {
  const queryClient = useQueryClient();
  const signedIn = !!useQuery(orpc.me.get.queryOptions()).data;
  const { mutate } = useMutation(orpc.notifications.markPostRead.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.notifications.key() }) }));
  useEffect(() => {
    if (open && signedIn) mutate({ postId: post.id });
  }, [open, signedIn, post.id, post.commentCount, mutate]);
}

/**
 * A post in a list or on its page. Display settings are honoured: hidden author and time, hidden like count.
 * The "More" menu holds what the viewer may do with it.
 */
export function PostCard({
  post,
  detail = false,
  showSpace = false,
  spaceName: name,
  byActivity = false,
  onComment,
}: {
  post: Post;
  detail?: boolean;
  /** "Posted in <space>" (feeds that mix spaces). */
  showSpace?: boolean;
  /** Space name for the detail back link, when already loaded. */
  spaceName?: string;
  /** The list is ordered by the latest comment, so the byline says when that was. */
  byActivity?: boolean;
  /** On the post's page: take the viewer to the comment box. */
  onComment?: () => void;
}) {
  useReadOnOpen(post, detail);
  // Moderators (and the author of their own post) still see what is hidden from members, marked as hidden.
  const { author, date, membersSee } = visibleMeta(post);
  const authorNote = !!author && !membersSee.author;
  // The discussion line says when someone last spoke, so nothing else on the card does.
  const discussion = detail ? null : post.discussion;
  const lastComment = discussion ? null : lastCommentAt(post);
  // A phone's bar names the post once its title has scrolled away.
  const heading = useRef<HTMLHeadingElement>(null);
  const titleGone = useScrolledPast(() => heading.current, 56);
  const scheduledFor = post.publishedAt ? formatFull(post.publishedAt) : "";
  const showSpaceName = showSpace || detail ? post.spaceId : undefined;
  const byline = (
    <AuthorLine
      author={author}
      date={date}
      viaAgent={post.viaAgent}
      spaceId={showSpaceName}
      topics={post.topics}
      pinned={!!post.pinnedAt}
      lastComment={byActivity ? lastComment : undefined}
    />
  );
  // Only what changes what the reader can do stays a tag.
  const hasTags = post.status === "draft" || (post.status === "scheduled" && post.publishedAt) || authorNote || (post.canModerate && post.excludeFromFeed);
  const tags = hasTags && (
    <div className="flex flex-wrap gap-1.5">
      {post.status === "draft" && (
        <Tag>
          <Trans>Draft</Trans>
        </Tag>
      )}
      {post.status === "scheduled" && post.publishedAt && (
        <Tag>
          <Clock className="size-3 shrink-0" /> <Trans>Scheduled · {scheduledFor}</Trans>
        </Tag>
      )}
      {authorNote && (
        <Tag>
          <Trans>Author and time hidden</Trans>
        </Tag>
      )}
      {post.canModerate && post.excludeFromFeed && (
        <Tag>
          <Trans>Not in feed</Trans>
        </Tag>
      )}
    </div>
  );

  // The post's page shows the body with all its pictures, under the cover.
  const cover = post.coverUrl ? (
    <div className="@container overflow-hidden rounded-xl bg-muted dark:border">
      <PostPicture src={post.coverUrl} />
    </div>
  ) : null;
  // The words the member wrote; a post of only a link card has none, so then whatever the text holds.
  const prose = detail ? { text: "", cut: false } : postExcerpt(post.body);
  const excerpt = detail ? "" : prose.text || (post.title ? "" : previewText(post.bodyText));
  const cluster = <PostActionCluster post={post} detail={detail} />;
  // Pending and rejected posts lead with the review note, so the title row moves down one.
  const held = post.status === "pending" || post.status === "rejected";
  const titleRow = held ? "shell:row-start-2" : "shell:row-start-1";

  return (
    <article
      className={cn(
        "relative",
        detail
          ? "max-shell:contents shell:grid shell:w-full shell:grid-cols-[minmax(0,1fr)_auto] shell:items-start shell:gap-x-3 shell:rounded-xl shell:border shell:bg-card shell:px-5 shell:py-5"
          : feedCardClass,
      )}
    >
      <ReviewBanner post={post} />
      {detail && (
        // A phone's 56px sticky bar. The article is `contents` there, so the bar sticks against the page. -mx-4 pulls it into the gutters; below sm its content moves to 20px, matching the article's inset. From `shell` it is only the title row's cluster.
        <div className={cn("sticky top-0 z-30 -mx-4 flex h-14 items-center justify-between gap-2 border-b bg-background px-4 max-sm:px-5 shell:static shell:z-auto shell:mx-0 shell:h-auto shell:justify-end shell:border-0 shell:bg-transparent shell:px-0", titleRow, "shell:col-start-2")}>
          <Link
            to="/spaces/$spaceId"
            params={{ spaceId: post.spaceId }}
            aria-label={name ? t`Back to ${name}` : t`Back to space`}
            className={cn("flex h-14 min-w-0 flex-1 items-center gap-2 rounded-md font-sans text-sm text-foreground shell:hidden", focusRing)}
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full border hover:bg-muted">
              <ArrowLeft className="size-4" />
            </span>
            {titleGone && post.title && <span className="min-w-0 truncate font-semibold">{titleText(post.title)}</span>}
          </Link>
          {cluster}
        </div>
      )}
      {/* Phone detail inset: the shell gives 16px, px-1 brings the article to 20px from the viewport edge below sm. */}
      <div className={detail ? "max-sm:px-1 shell:contents" : "contents"}>
        {detail ? (
          post.title ? (
            <h1 ref={heading} className={cn("min-w-0 text-balance hyphens-manual wrap-anywhere font-sans! text-title font-semibold text-foreground shell:col-start-1", titleRow)}>{titleText(post.title)}</h1>
          ) : (
            <span className={cn("mt-4 shell:col-start-1 shell:mt-0", titleRow)} />
          )
        ) : (
          // Person first. Below sm only the ⋯ is in the cluster, level with the name.
          <>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">{byline}</div>
              <div className="-mr-1 flex shrink-0 items-center max-sm:-mt-1 max-sm:-mr-3">{cluster}</div>
            </div>
            {tags && <div className="mt-2">{tags}</div>}
            {post.title && (
              <Link
                to="/posts/$postId"
                params={{ postId: post.id }}
                className={cn("mt-3 line-clamp-2 min-h-6 min-w-0 text-balance hyphens-manual wrap-anywhere font-sans text-title-sm font-semibold text-foreground hover:underline", focusRing)}
              >
                {titleText(post.title)}
              </Link>
            )}
          </>
        )}
        <div className={cn(detail && "shell:col-span-2", detail && (held ? "shell:row-start-3" : "shell:row-start-2"))}>
        {detail && <div className="mt-3">{byline}</div>}
        {detail && tags && <div className="mt-2">{tags}</div>}
        {detail && cover && <div className="mt-4">{cover}</div>}
        {detail && post.summaryAvailable && (
          <div className="mt-4">
            <SummaryBlock post={post} />
          </div>
        )}
        {detail ? (
          <div className="mt-4">
            <RichText doc={post.body} />
          </div>
        ) : (
          <div className={post.title ? "mt-2" : "mt-3"}>
            <Excerpt text={excerpt} shortened={prose.cut} postId={post.id} />
            <FeedMedia post={post} linked={!!(post.title || excerpt)} />
            {post.event && <FeedEvent postId={post.id} event={post.event} />}
          </div>
        )}
        {post.poll && <PollCard post={post} />}
        {post.status !== "pending" && post.status !== "rejected" && <PostEngagement post={post} lastComment={byActivity ? null : lastComment} onComment={onComment} />}
        {discussion && <DiscussionLine postId={post.id} discussion={discussion} />}
        </div>
      </div>
    </article>
  );
}

/**
 * "AI summary" (design v0.4, post detail): offered only for long posts or busy discussions; built from what every
 * reader sees (held and hidden comments never go in). Without a language model it is an extractive summary.
 */
function SummaryBlock({ post }: { post: Post }) {
  const [open, setOpen] = useState(false);
  const summary = useQuery({ ...orpc.posts.summary.queryOptions({ input: { postId: post.id } }), enabled: open, retry: false });
  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Sparkles /> <Trans>AI summary</Trans>
      </Button>
    );
  }
  return (
    <AiAnswer className="space-y-1.5 rounded-xl bg-sidebar px-4 py-3">
      <p className="flex flex-wrap items-center gap-1.5 text-meta font-medium text-muted-foreground">
        <Sparkles className="size-3.5 shrink-0" /> <Trans>AI summary</Trans>
        {summary.data && (
          <>
            {" · "}
            {summary.data.basedOn.comments ? (
              <Plural value={summary.data.basedOn.comments} one="Post and # comment" other="Post and # comments" />
            ) : (
              <Trans context="summary source">Post</Trans>
            )}
          </>
        )}
        {summary.data && !summary.data.generated && (
          <>
            {" · "}
            <Trans>Excerpt</Trans>
          </>
        )}
      </p>
      {!summary.data && <QueryState compact query={summary} skeleton={<Skeleton className="h-10" />} />}
      {summary.data && <p className="text-body whitespace-pre-wrap">{summary.data.summary}</p>}
    </AiAnswer>
  );
}

/**
 * Held posts, seen only by their author and moderators: why the post waits, or the moderator's note when it
 * was not approved (editing it asks for another review).
 */
function ReviewBanner({ post }: { post: Post }) {
  const review = post.review;
  if (!review || (post.status !== "pending" && post.status !== "rejected")) return null;
  const why = new Intl.ListFormat(intlTag(), { style: "short", type: "conjunction" }).format(review.reasons.map((r) => REVIEW_REASONS[r]));
  const note = review.note;
  if (post.status === "rejected") {
    return (
      <div role="status" className="mb-4 flex gap-2 rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive shell:col-span-2">
        <XCircle className="mt-0.5 size-4 shrink-0" />
        <div>
          <p className="font-medium">
            <Trans>This post wasn't approved. Only you and the admins can see it.</Trans>
          </p>
          {note && (
            <p>
              <Trans>Reason: {note}</Trans>
            </p>
          )}
          {post.canEdit && (
            <p className="text-meta opacity-80">
              <Trans>Editing it sends it for review again.</Trans>
            </p>
          )}
        </div>
      </div>
    );
  }
  return (
    <div role="status" className="mb-4 flex gap-2 rounded-xl bg-muted px-4 py-3 text-sm shell:col-span-2">
      <Hourglass className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div>
        <p className="font-medium">
          <Trans>Waiting for review</Trans>
        </p>
        <p className="text-muted-foreground">
          {why ? (
            <Trans>Others can see this post once an admin or moderator approves it ({why}). For now only you, the admins and the moderators can see it.</Trans>
          ) : (
            <Trans>Others can see this post once an admin or moderator approves it. For now only you, the admins and the moderators can see it.</Trans>
          )}
        </p>
      </div>
    </div>
  );
}

type DialogKind = "edit" | "poll" | "move" | "authorTime" | "slug" | "report" | null;

/** The "More" menu: by role (design: post more-menu board). Members copy the link; authors edit and delete; moderators get the rest. */
function PostMenu({ post, detail }: { post: Post; detail: boolean }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<DialogKind>(null);
  const me = useQuery(orpc.me.get.queryOptions());
  const opts = { onSuccess: () => void postsChanged(queryClient), onError: (e: Error) => toast({ message: e.message, tone: "error" }) };
  const moderate = useMutation(orpc.posts.moderate.mutationOptions(opts));
  // The post leaves the list it was published from, so a line says where it went.
  const publish = useMutation(
    orpc.posts.publish.mutationOptions({
      ...opts,
      onSuccess: () => {
        void postsChanged(queryClient);
        toast({ message: t`Post published` });
      },
    }),
  );
  const remove = useMutation(
    orpc.posts.delete.mutationOptions({
      ...opts,
      onSuccess: () => {
        void postsChanged(queryClient);
        if (detail) navigate({ to: "/spaces/$spaceId", params: { spaceId: post.spaceId } });
      },
    }),
  );
  const set = (patch: Omit<Parameters<typeof moderate.mutate>[0], "postId">) => moderate.mutate({ postId: post.id, ...patch });
  const setSaved = useSetSaved("post", post.id);
  const setFollowing = useFollowPost(post.id);
  const block = useMutation(
    orpc.chat.block.mutationOptions({
      onSuccess: (_, { actorId }) => undoToast(t`Blocked ${authorName}`, () => client.chat.unblock({ actorId })),
      onError: (e) => toast({ message: e.message, tone: "error" }),
    }),
  );
  const { author } = post;
  const isMine = !!me.data && me.data.id === author?.id;
  const { t } = useLingui();
  const authorName = author?.displayName ?? "";
  const close = (open: boolean) => !open && setDialog(null);

  return (
    <>
      <Menu label={t`More`} trigger={<MoreHorizontal className={detail ? "size-[18px]" : "size-4"} />}>
        {post.status === "published" && <MenuItem onClick={() => void setSaved(!post.bookmarked)}>{post.bookmarked ? t`Unsave` : t({ message: "Save", context: "bookmark" })}</MenuItem>}
        {post.status === "published" && (
          <MenuItem hint={post.following ? undefined : t`Get notified about new comments`} onClick={() => void setFollowing(!post.following)}>
            {post.following ? t`Unfollow` : t`Follow post`}
          </MenuItem>
        )}
        <MenuItem onClick={() => copyPostLink(post.id)?.then(() => toast({ message: t`Link copied` }))}>{t`Copy link`}</MenuItem>
        {post.canEdit && <MenuItem onClick={() => setDialog("edit")}>{t`Edit`}</MenuItem>}
        {post.canEdit && (
          <MenuItem hint={post.poll?.optionsLocked ? t`People have voted, so the options are locked` : undefined} onClick={() => setDialog("poll")}>
            {post.poll ? t`Edit poll` : t`Add a poll`}
          </MenuItem>
        )}
        {post.canModerate && (
          <>
            {(post.status === "draft" || post.status === "scheduled") && <MenuItem onClick={() => publish.mutate({ postId: post.id })}>{t`Publish now`}</MenuItem>}
            <MenuItem hint={t`Pin within the space`} onClick={() => set({ pinned: !post.pinnedAt })}>
              {post.pinnedAt ? t`Unpin` : t`Pin`}
            </MenuItem>
            <MenuItem hint={t`The sidebar's "Trending posts"`} onClick={() => set({ featured: !post.featuredAt })}>
              {post.featuredAt ? t`Remove from trending posts` : t`Pin to trending posts`}
            </MenuItem>
            <MenuItem hint={t`Keeps comments and reactions`} onClick={() => setDialog("move")}>
              {t`Move to another space`}
            </MenuItem>
            <MenuSeparator />
            <MenuItem hint={post.commentsClosed ? undefined : t`Existing comments stay; no new comments`} onClick={() => set({ commentsClosed: !post.commentsClosed })}>
              {post.commentsClosed ? t`Reopen comments` : t`Close comments`}
            </MenuItem>
            <MenuItem hint={post.commentsHidden ? undefined : t`Members can't see the comments at all`} onClick={() => set({ commentsHidden: !post.commentsHidden })}>
              {post.commentsHidden ? t`Show comments` : t`Hide comments`}
            </MenuItem>
            <MenuItem onClick={() => set({ likesHidden: !post.likesHidden })}>{post.likesHidden ? t`Show like count` : t`Hide like count`}</MenuItem>
            <MenuItem onClick={() => set({ authorHidden: !post.authorHidden })}>{post.authorHidden ? t`Show author and time` : t`Hide author and time`}</MenuItem>
            <MenuItem hint={t`Also leaves it out of digests`} onClick={() => set({ excludeFromFeed: !post.excludeFromFeed })}>
              {post.excludeFromFeed ? t`Show in feed again` : t`Keep out of feed`}
            </MenuItem>
            <MenuSeparator />
            <MenuItem hint={t`For migrating content`} onClick={() => setDialog("authorTime")}>
              {t`Change author`}
            </MenuItem>
            {post.status === "published" && (
              <MenuItem hint={t`Backfill the original time`} onClick={() => setDialog("authorTime")}>
                {t`Change publish time`}
              </MenuItem>
            )}
            <MenuItem onClick={() => setDialog("slug")}>{t`Custom link`}</MenuItem>
          </>
        )}
        {me.data && !isMine && (
          <>
            <MenuSeparator />
            {me.data.kind === "human" && !post.canModerate && author && isBlockable(author) && (
              <MenuItem hint={t`They can't message you anymore, and won't be told`} onClick={() => block.mutate({ actorId: author.id })}>
                {t`Block author`}
              </MenuItem>
            )}
            <MenuItem danger onClick={() => setDialog("report")}>
              {t`Report post`}
            </MenuItem>
          </>
        )}
        {post.canEdit && (
          <>
            <MenuSeparator />
            <MenuItem danger onClick={async () => (await askToConfirm({ title: t`Delete this post?`, action: t`Delete post` })) && remove.mutate({ postId: post.id })}>
              {t`Delete post`}
            </MenuItem>
          </>
        )}
      </Menu>
      {dialog === "edit" && <EditPostDialog post={post} open onOpenChange={close} />}
      {dialog === "poll" && <EditPollDialog post={post} onClose={() => setDialog(null)} />}
      {dialog === "move" && <MovePostDialog post={post} open onOpenChange={close} />}
      {dialog === "authorTime" && <AuthorTimeDialog post={post} open onOpenChange={close} />}
      {dialog === "slug" && <SlugDialog post={post} open onOpenChange={close} />}
      {dialog === "report" && <ReportDialog subject={{ type: "post", id: post.id }} open onOpenChange={close} />}
    </>
  );
}
