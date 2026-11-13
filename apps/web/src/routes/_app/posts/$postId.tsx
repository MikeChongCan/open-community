import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useRouterState } from "@tanstack/react-router";
import { ArrowLeft, EyeOff, Lock } from "lucide-react";
import { Comments, FirstReplyBanner } from "@/components/comments";
import { PostCard } from "@/components/post-card";
import { PostSuggestions } from "@/components/post-suggestions";
import { RestrictedAction } from "@/components/restricted-action";
import { ErrorState, NotFound, SkeletonList } from "@/components/ui/states";
import { errorCode, orpc } from "@/lib/api";

export const Route = createFileRoute("/_app/posts/$postId")({ component: PostPage });

function PostPage() {
  const { postId } = Route.useParams();
  const post = useQuery({ ...orpc.posts.get.queryOptions({ input: { postId } }), retry: false });
  const me = useQuery(orpc.me.get.queryOptions());
  // `#reply-<id>`: opened from the first-reply notification, with quick responses (key moment 3).
  // `#comment-<id>`: opened at a comment (search, saved items).
  const hash = useRouterState({ select: (r) => r.location.hash });
  const replyId = hash.startsWith("reply-") ? hash.slice(6) : undefined;
  const highlightId = replyId ?? (hash.startsWith("comment-") ? hash.slice(8) : undefined);
  if (post.isError && errorCode(post.error) === "FORBIDDEN") {
    return <RestrictedAction title="这篇帖子在私密空间里" reason="加入这个空间后才能查看。可以在空间列表里找到它并申请加入。" blocked="查看帖子" />;
  }
  if (post.isError) return errorCode(post.error) === "NOT_FOUND" ? <NotFound /> : <ErrorState error={post.error} onRetry={() => post.refetch()} />;
  if (!post.data) return <SkeletonList variant="cards" count={1} />;
  const p = post.data;
  return (
    <div className="space-y-6">
      <Link to="/spaces/$spaceId" params={{ spaceId: p.spaceId }} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="size-4" /> 返回空间
      </Link>
      {replyId && <FirstReplyBanner postId={p.id} commentId={replyId} />}
      <PostCard post={p} detail />
      {p.canModerate && <PostSuggestions postId={p.id} />}
      {p.status !== "published" || (p.commentsHidden && !p.canModerate) ? null : (
        <>
          {p.commentsHidden && (
            <p className="flex items-center gap-2 rounded-2xl bg-muted px-4 py-3 text-sm text-muted-foreground">
              <EyeOff className="size-4" /> 评论区已对成员隐藏，只有管理员和版主能看到。
            </p>
          )}
          {p.commentsClosed && (
            <p className="flex items-center gap-2 rounded-2xl bg-muted px-4 py-3 text-sm text-muted-foreground" role="status">
              <Lock className="size-4" /> 评论已关闭。已有的评论会保留，但不能再发表新评论。
            </p>
          )}
          <Comments postId={postId} spaceId={p.spaceId} disabled={(p.commentsClosed || p.commentsHidden) && !p.canModerate} highlightId={highlightId}
            answer={{ acceptedCommentId: p.acceptedCommentId, canAccept: me.data?.kind === "human" && (p.canModerate || p.author.id === me.data.id) }}
          />
        </>
      )}
    </div>
  );
}
