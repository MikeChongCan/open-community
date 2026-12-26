import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useRef } from "react";
import { ArrowLeft, EyeOff, Lock } from "lucide-react";
import { Trans, useLingui } from "@lingui/react/macro";
import { Comments, FirstReplyBanner, type CommentBoxHandle } from "@/components/comments";
import { DetailState } from "@/components/detail-state";
import { PostCard } from "@/components/post-card";
import { PostSuggestions } from "@/components/post-suggestions";
import { RestrictedAction } from "@/components/restricted-action";
import { textActionClass } from "@/components/ui/text-action";
import { cn } from "@/lib/utils";
import { NotFound, SkeletonList, QueryState } from "@/components/ui/states";
import { errorCode, orpc, isMissing } from "@/lib/api";

export const Route = createFileRoute("/_app/posts/$postId")({ component: PostPage });

function PostPage() {
  const { t } = useLingui();
  const { postId } = Route.useParams();
  const navigate = useNavigate();
  const post = useQuery({ ...orpc.posts.get.queryOptions({ input: { postId } }), retry: false });
  const me = useQuery(orpc.me.get.queryOptions());
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  // `#reply-<id>`: opened from the first-reply notification, with quick responses (key moment 3).
  // `#comment-<id>`: opened at a comment (search, saved items).
  const hash = useRouterState({ select: (r) => r.location.hash });
  // `#write`: Comment was pressed. `#comments`: "Last comment" was.
  const anchor = hash === "write" || hash === "comments" ? hash : null;
  const comments = useRef<CommentBoxHandle>(null);
  const replyId = hash.startsWith("reply-") ? hash.slice(6) : undefined;
  const highlightId = replyId ?? (hash.startsWith("comment-") ? hash.slice(8) : undefined);
  if (post.isError && errorCode(post.error) === "FORBIDDEN") {
    // The server does not say which space, so the way on is the list of them.
    return (
      <DetailState kind="post">
        <RestrictedAction
          title={t`This post is in a private space`}
          reason={t`Join this space to view it. You can find it in the space list and request to join.`}
          blocked={t`View post`}
          action={{ label: t`Browse spaces`, onClick: () => void navigate({ to: "/spaces" }) }}
        />
      </DetailState>
    );
  }
  if (isMissing(post.error)) return <DetailState kind="post"><NotFound /></DetailState>;
  if (!post.data) return <DetailState kind="post"><QueryState query={post} skeleton={<SkeletonList variant="cards" count={1} />} /></DetailState>;
  const p = post.data;
  const name = spaces.data?.spaces.find((s) => s.id === p.spaceId)?.name;
  return (
    <div className="flex flex-col gap-4">
      {/* The reading column: full width on phones; from `shell` the feed column's 680px, so the article, suggestions and
          comments keep the feed's left edge. */}
      <div className="mx-auto flex w-full flex-col gap-4 shell:max-w-[680px]">
        {/* From `shell`. A phone's post card draws the sticky back bar instead. */}
        <Link to="/spaces/$spaceId" params={{ spaceId: p.spaceId }} className={cn("hidden min-h-6 max-w-full min-w-0 items-center gap-1.5 self-start text-sm shell:flex", textActionClass)}>
          <ArrowLeft className="size-4 shrink-0" />
          <span className="min-w-0 truncate">{name ? <Trans>Back to {name}</Trans> : <Trans>Back to space</Trans>}</span>
        </Link>
        {replyId && <FirstReplyBanner postId={p.id} commentId={replyId} />}
        <PostCard post={p} detail spaceName={name} onComment={() => comments.current?.write()} />
        {p.canModerate && <PostSuggestions postId={p.id} />}
        {p.status !== "published" || (p.commentsHidden && !p.canModerate) ? null : (
          <>
            {p.commentsHidden && (
              <p className="flex items-center gap-2 rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground">
                <EyeOff className="size-4 shrink-0" /> <Trans>Comments are hidden from members. Only admins and moderators can see them.</Trans>
              </p>
            )}
            {p.commentsClosed && (
              <p className="flex items-center gap-2 rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground" role="status">
                <Lock className="size-4 shrink-0" /> <Trans>Comments are closed. Existing comments stay, but no new comments can be posted.</Trans>
              </p>
            )}
            <Comments ref={comments} anchor={anchor} postId={postId} spaceId={p.spaceId} disabled={(p.commentsClosed || p.commentsHidden) && !p.canModerate} highlightId={highlightId}
              answer={{ acceptedCommentId: p.acceptedCommentId, canAccept: me.data?.kind === "human" && (p.canModerate || p.author?.id === me.data.id) }}
            />
          </>
        )}
      </div>
    </div>
  );
}
