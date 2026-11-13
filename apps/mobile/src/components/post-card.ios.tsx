import { Link } from "expo-router";
import { ActivityIndicator, Image, Pressable, Text, View } from "react-native";
import { AuthorLine } from "@/components/actor";
import { MoreMenu } from "@/components/more-menu";
import { PollCard } from "@/components/poll";
import { EditPostSheet } from "@/components/post-card-editor";
import { getPostReview, usePostCard, usePostSummary, type PostCardProps } from "@/components/post-card-hooks";
import { PreviewLink } from "@/components/preview-link";
import { ReactionBar } from "@/components/reactions";
import { RichText } from "@/components/rich-text";
import { Symbol } from "@/components/symbol";
import { fileSource } from "@/lib/api";
import { useColors } from "@/lib/colors";
import type { Post } from "@/lib/types";

export { useBookmark } from "@/components/post-card-hooks";

/** The link contains only post content; polls, reactions and menu buttons remain separate touch targets. */
export function PostCard({ post, detail = false, spaceName }: PostCardProps) {
  const colors = useColors();
  const card = usePostCard({ post, detail, spaceName });
  const content = (
    <View style={{ gap: 8 }}>
      {post.coverUrl && (
        <View style={{ borderRadius: 12, borderCurve: "continuous", overflow: "hidden", backgroundColor: colors.systemFill }}>
          <Image
            source={fileSource(post.coverUrl)}
            accessibilityLabel={post.title ? `${post.title}的封面` : "帖子封面"}
            style={{ width: "100%", aspectRatio: 2 }}
            resizeMode="cover"
          />
        </View>
      )}
      {post.title && (
        <Text numberOfLines={detail ? undefined : 2} selectable={detail} dynamicTypeRamp={detail ? "title2" : "headline"} style={{ fontSize: detail ? 22 : 17, fontWeight: detail ? "700" : "600", color: colors.label }}>
          {post.title}
        </Text>
      )}
      {/* A feed card with a cover shows the cover only: the body's first picture would repeat it under the excerpt. */}
      <RichText doc={post.body} clampLines={detail ? undefined : 3} media={detail || !post.coverUrl} selectable={detail} />
    </View>
  );
  return (
    <View
      style={{
        gap: 12,
        padding: 16,
        // The engagement row's 44pt targets already leave air under the icons: a feed card ends tighter.
        ...(detail ? null : { paddingBottom: 4 }),
        backgroundColor: colors.secondarySystemGroupedBackground,
        // On its own screen the post is an inset group on the grouped background; in a feed it runs full width.
        ...(detail ? { borderRadius: 12, borderCurve: "continuous" as const } : null),
      }}
    >
      <ReviewBanner post={post} />
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        {card.showAuthor ? <AuthorLine author={post.author} meta={card.meta} /> : <View style={{ flex: 1 }} />}
        <MoreMenu actions={card.actions} />
      </View>
      {(card.tags.length > 0 || post.topics.length > 0) && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          {card.tags.map((tag) => (
            <View key={tag.id} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Symbol name={tag.icon} size={13} color={colors.secondaryLabel} />
              <Text selectable dynamicTypeRamp="footnote" style={{ fontSize: 13, color: colors.secondaryLabel }}>{tag.label}</Text>
            </View>
          ))}
          {post.topics.map((topic) => <Text key={topic.id} selectable dynamicTypeRamp="footnote" style={{ fontSize: 13, color: colors.secondaryLabel }}>{topic.name}</Text>)}
        </View>
      )}
      {detail ? content : (
        <PreviewLink href={card.href} preview menu={
          card.actions.filter((action) => !action.hidden).map((action) => (
            <Link.MenuAction
              key={action.id}
              icon={action.icon}
              subtitle={action.hint}
              destructive={action.danger}
              disabled={action.disabled}
              isOn={action.selected}
              onPress={action.onPress}
            >
              {action.label}
            </Link.MenuAction>
          ))
        }>
          {/* Link asChild (Slot) drops a function style: the press feedback goes on an inner View. */}
          <Pressable accessibilityRole="link" accessibilityLabel={post.title || "查看帖子"}>
            {({ pressed }) => <View style={{ opacity: pressed ? 0.7 : 1 }}>{content}</View>}
          </Pressable>
        </PreviewLink>
      )}
      {detail && post.summaryAvailable && <SummaryBlock postId={post.id} />}
      {post.poll && <PollCard post={post} />}
      {card.showEngagement && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: detail ? 0 : -10 }}>
          <ReactionBar subjectType="post" subjectId={post.id} reactions={post.reactions} showCounts={card.showLikes} />
          <View style={{ flex: 1 }} />
          {card.showComments && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`评论 ${post.commentCount}`}
              onPress={card.open}
              style={{ minHeight: 44, minWidth: 44, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 4 }}
            >
              <Symbol name="bubble.right" size={18} color={colors.secondaryLabel} />
              <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: colors.secondaryLabel, fontVariant: ["tabular-nums"] }}>{post.commentCount}</Text>
            </Pressable>
          )}
          {card.published && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={post.bookmarked ? "取消收藏" : "收藏"}
              accessibilityState={{ selected: post.bookmarked, disabled: card.bookmark.pending }}
              disabled={card.bookmark.pending}
              onPress={card.bookmark.toggle}
              style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center", opacity: card.bookmark.pending ? 0.5 : 1 }}
            >
              <Symbol name={post.bookmarked ? "bookmark.fill" : "bookmark"} size={20} color={post.bookmarked ? colors.tint : colors.secondaryLabel} />
            </Pressable>
          )}
        </View>
      )}
      {detail && card.published && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={post.following ? "取消关注" : "关注帖子"}
          accessibilityState={{ selected: post.following, disabled: card.following.pending }}
          disabled={card.following.pending}
          onPress={card.following.toggle}
          style={{ minHeight: 44, alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 8, opacity: card.following.pending ? 0.5 : 1 }}
        >
          <Symbol name={post.following ? "bell.slash" : "bell"} size={18} color={colors.tint} />
          <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: colors.tint }}>{post.following ? "取消关注" : "关注帖子"}</Text>
        </Pressable>
      )}
      {card.editing && <EditPostSheet post={post} onClose={card.closeEditor} />}
    </View>
  );
}

function ReviewBanner({ post }: { post: Post }) {
  const colors = useColors();
  const review = getPostReview(post);
  if (!review) return null;
  const color = review.rejected ? colors.destructive : colors.secondaryLabel;
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Symbol name={review.rejected ? "exclamationmark.circle" : "clock"} size={17} color={color} />
        <Text selectable dynamicTypeRamp="subheadline" style={{ flex: 1, fontSize: 15, fontWeight: "600", color }}>{review.title}</Text>
      </View>
      {review.description && <Text selectable dynamicTypeRamp="subheadline" style={{ fontSize: 15, color }}>{review.description}</Text>}
    </View>
  );
}

function SummaryBlock({ postId }: { postId: string }) {
  const colors = useColors();
  const { open, reveal, summary } = usePostSummary(postId);
  return (
    <View style={{ gap: 8 }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} disabled={open} onPress={reveal} style={{ minHeight: 44, alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Symbol name="sparkles" size={17} color={colors.tint} />
        <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: colors.tint }}>AI 摘要</Text>
      </Pressable>
      {open && (
        <>
          {summary.data && <Text selectable dynamicTypeRamp="footnote" style={{ fontSize: 13, color: colors.secondaryLabel }}>正文{summary.data.basedOn.comments ? `与 ${summary.data.basedOn.comments} 条评论` : ""}{!summary.data.generated && " · 摘录"}</Text>}
          {summary.isLoading && <ActivityIndicator accessibilityLabel="正在生成摘要" color={colors.secondaryLabel} style={{ alignSelf: "flex-start" }} />}
          {summary.error && <Text selectable dynamicTypeRamp="body" style={{ fontSize: 17, color: colors.destructive }}>{summary.error.message}</Text>}
          {summary.data && <Text selectable dynamicTypeRamp="body" style={{ fontSize: 17, color: colors.label }}>{summary.data.summary}</Text>}
        </>
      )}
    </View>
  );
}
