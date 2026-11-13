import { Pressable, Text, View } from "react-native";
import { Image } from "@/components/photo";
import { fileSource } from "@/lib/api";
import { serif } from "@/lib/theme";
import type { Post } from "@/lib/types";
import { AuthorLine } from "@/components/actor";
import { MoreMenu } from "@/components/more-menu";
import { PollCard } from "@/components/poll";
import { EditPostSheet } from "@/components/post-card-editor";
import { getPostReview, usePostCard, usePostSummary, type PostCardProps } from "@/components/post-card-hooks";
import { ReactionBar } from "@/components/reactions";
import { RichText } from "@/components/rich-text";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";
import { Button, Notice } from "@/components/ui";

export { useBookmark } from "@/components/post-card-hooks";

function Tag({ label, icon }: { label: string; icon?: string }) {
  const c = useColors();
  return (
    <View className="flex-row items-center gap-1 rounded-sm bg-muted px-1.5 py-0.5">
      {icon && <Symbol name={icon} size={11} color={c.secondaryLabel} />}
      <Text className="text-xs font-medium text-muted-foreground">{label}</Text>
    </View>
  );
}

/**
 * A post in a list or on its own screen (design v0.4: 16px card, serif title). Hidden author, time and like counts
 * are honoured; moderators still see them, marked. "···" holds what the viewer may do with it.
 */
export function PostCard({ post, detail = false, spaceName }: PostCardProps) {
  const c = useColors();
  const { actions, bookmark, following, editing, closeEditor, meta, tags, showAuthor, showLikes, showComments, showEngagement, published, open } = usePostCard({ post, detail, spaceName });
  return (
    <View className="gap-3 rounded-2xl border border-border bg-card p-4">
      <ReviewBanner post={post} />
      <View className="flex-row items-start gap-2">
        {showAuthor ? <AuthorLine author={post.author} meta={meta} /> : <View className="flex-1" />}
        <MoreMenu actions={actions} />
      </View>
      {(post.pinnedAt || post.status === "draft" || post.status === "scheduled" || post.topics.length > 0) && (
        <View className="flex-row flex-wrap gap-1.5">
          {tags.map((tag) => <Tag key={tag.id} label={tag.label} icon={tag.id === "pinned" ? "pin.fill" : undefined} />)}
          {post.topics.map((t) => (
            <View key={t.id} className="rounded-full border border-input px-2 py-0.5">
              <Text className="text-xs text-muted-foreground">{t.name}</Text>
            </View>
          ))}
        </View>
      )}
      <Pressable disabled={detail} onPress={open} accessibilityRole={detail ? undefined : "link"} className="gap-2">
        {post.coverUrl && <Image source={fileSource(post.coverUrl)} className="w-full rounded-xl bg-muted" style={{ aspectRatio: 2 }} resizeMode="cover" />}
        {post.title && (
          <Text numberOfLines={detail ? undefined : 2} className={`font-semibold text-foreground ${detail ? "text-title" : "text-title-sm"}`} style={{ fontFamily: serif }}>
            {post.title}
          </Text>
        )}
        <RichText doc={post.body} clampLines={detail ? undefined : 3} />
      </Pressable>
      {detail && post.summaryAvailable && <SummaryBlock postId={post.id} />}
      {post.poll && <PollCard post={post} />}
      {showEngagement && (
        <View className="flex-row flex-wrap items-center gap-2">
          <ReactionBar subjectType="post" subjectId={post.id} reactions={post.reactions} showCounts={showLikes} />
          <View className="flex-1" />
          {showComments && (
            <Pressable accessibilityRole="button" accessibilityLabel={`评论 ${post.commentCount}`} onPress={open} className="h-9 flex-row items-center gap-1 px-2">
              <Symbol name="bubble.right" size={16} color={c.secondaryLabel} />
              <Text className="text-meta text-muted-foreground">{post.commentCount}</Text>
            </Pressable>
          )}
          {published && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={post.bookmarked ? "取消收藏" : "收藏"}
              accessibilityState={{ selected: post.bookmarked }}
              disabled={bookmark.pending}
              onPress={bookmark.toggle}
              className="h-9 items-center justify-center px-2"
            >
              <Symbol name={post.bookmarked ? "star.fill" : "star"} size={18} color={post.bookmarked ? c.tint : c.secondaryLabel} />
            </Pressable>
          )}
        </View>
      )}
      {detail && published && (
        <Button
          small
          variant={post.following ? "secondary" : "outline"}
          className="self-start"
          icon={post.following ? "bell.slash" : "bell"}
          label={post.following ? "取消关注" : "关注帖子"}
          disabled={following.pending}
          onPress={following.toggle}
        />
      )}
      {editing && <EditPostSheet post={post} onClose={closeEditor} />}
    </View>
  );
}

/** "AI 摘要" (design v0.4, post detail): for long posts or busy discussions, built from what every reader sees. */
function SummaryBlock({ postId }: { postId: string }) {
  const { open, reveal, summary } = usePostSummary(postId);
  const c = useColors();
  if (!open) return <Button small variant="outline" className="self-start" icon="sparkles" label="AI 摘要" onPress={reveal} />;
  return (
    <View className="gap-1.5 rounded-xl bg-sidebar px-4 py-3">
      <View className="flex-row items-center gap-1">
        <Symbol name="sparkles" size={13} color={c.secondaryLabel} />
        <Text className="text-meta font-medium text-muted-foreground">
        AI 摘要
        {summary.data && ` · 正文${summary.data.basedOn.comments ? `与 ${summary.data.basedOn.comments} 条评论` : ""}`}
        {summary.data && !summary.data.generated && " · 摘录"}
        </Text>
      </View>
      {summary.isLoading && <View className="h-10 rounded bg-muted" />}
      {summary.error && <Text className="text-sm text-destructive">{summary.error.message}</Text>}
      {summary.data && <Text className="text-body text-foreground">{summary.data.summary}</Text>}
    </View>
  );
}

/** Held posts, seen only by their author and moderators: why it waits, or the note when it was not approved. */
function ReviewBanner({ post }: { post: Post }) {
  const review = getPostReview(post);
  if (!review) return null;
  if (review.rejected) {
    return (
      <Notice tone="danger">
        <Text className="text-sm font-medium text-destructive">{review.title}</Text>
        {review.description && <Text className="text-sm text-destructive">{review.description}</Text>}
      </Notice>
    );
  }
  return (
    <Notice>
      <View className="flex-row items-center gap-1.5">
        <ClockIcon />
        <Text className="text-sm font-medium text-foreground">{review.title}</Text>
      </View>
      <Text className="text-sm text-muted-foreground">{review.description}</Text>
    </Notice>
  );
}

function ClockIcon() {
  const c = useColors();
  return <Symbol name="clock" size={14} color={c.label} />;
}
