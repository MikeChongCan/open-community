import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link, router } from "expo-router";
import { useState } from "react";
import { Image, Pressable, Text, useWindowDimensions, View } from "react-native";
import { PushedNavHeader } from "@/components/community-hub";
import { DiscussionLine } from "@/components/discussion-line";
import { CardEvent } from "@/components/events";
import { MoreMenu } from "@/components/more-menu";
import { PictureLink } from "@/components/picture-link";
import { PollCard } from "@/components/poll";
import { EditPostSheet } from "@/components/post-card-editor";
import { getPostReview, summaryBasis, usePostCard, usePostSummary, type PostCardProps } from "@/components/post-card-hooks";
import { PostActionRow } from "@/components/post-action-row";
import { PostByline } from "@/components/post-byline";
import { PreviewLink } from "@/components/preview-link";
import { ReactionBreakdownSheet, ReactionPickerModal } from "@/components/reactions";
import { RichText } from "@/components/rich-text";
import { Symbol } from "@/components/symbol";
import { Badge, Button } from "@/components/ui";
import { fileSource } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { PRESSED_OPACITY, RADIUS } from "@/lib/style";
import type { Post } from "@/lib/types";

export { useBookmark } from "@/components/post-card-hooks";

/**
 * Flat, edge-to-edge post row (feed or space) or post detail reading canvas on iOS.
 * List rows omit visible per-row •••; all post actions remain reachable via native iOS long-press
 * context menu (preview off), VoiceOver `accessibilityActions`, and the post detail nav bar •••.
 */
export function PostCard({ post, detail = false, spaceName, variant = "feed", onComment, navTitle = "", navScrolled, onTitleLayout }: PostCardProps) {
  const { t } = useLingui();
  const colors = useColors();
  const large = useWindowDimensions().fontScale >= 1.6;
  const card = usePostCard({ post, detail, spaceName, onComment });
  const [cut, setCut] = useState(false);
  const { author } = card;

  if (detail) {
    return (
      <View style={{ paddingHorizontal: 20, gap: 16, backgroundColor: colors.systemBackground }}>
        <PushedNavHeader title={navTitle} scrolled={navScrolled} right={<MoreMenu large circular actions={card.actions} />} />
        <ReviewBanner post={post} />
        <View onLayout={onTitleLayout}>
          {spaceName ? (
            <Pressable
              accessibilityRole="link"
              hitSlop={{ left: 8, right: 8 }}
              onPress={() => router.push({ pathname: "/spaces/[spaceId]", params: { spaceId: post.spaceId } })}
              // 44 pt to touch, one line in the layout.
              style={({ pressed }) => ({ alignSelf: "flex-start", minWidth: 44, minHeight: 44, justifyContent: "center", marginVertical: -13, opacity: pressed ? PRESSED_OPACITY : 1 })}
            >
              <Text allowFontScaling dynamicTypeRamp="footnote" style={{ fontSize: 13, lineHeight: 18, fontWeight: "500", color: colors.secondaryLabel }}>
                {spaceName}
              </Text>
            </Pressable>
          ) : null}
          {post.title ? (
            <Text
              selectable
              allowFontScaling
              dynamicTypeRamp="title1"
              style={{ marginTop: spaceName ? 6 : 0, fontSize: 28, lineHeight: 34, fontWeight: "700", letterSpacing: -0.3, color: colors.label }}
            >
              {post.title}
            </Text>
          ) : null}
          {author ? (
            <View style={{ marginTop: 12 }}>
              <PostByline
                post={post}
                author={author}
                pinned={!!post.pinnedAt}
                meta={[card.detailDate, ...post.topics.map((topic) => topic.name), post.viaAgent ? t`via ${ph({ agent: post.viaAgent.displayName })}` : ""]}
              />
            </View>
          ) : null}
        </View>
        <StatusLabels tags={card.tags} pinnedShown={!!author} />
        {post.coverUrl && (
          <PictureLink src={post.coverUrl} label={post.title ? t`Cover of ${ph({ title: post.title })}` : t`Post cover`}>
            <View style={{ borderRadius: RADIUS.container, borderCurve: "continuous", overflow: "hidden", backgroundColor: colors.surfaceSecondary }}>
              <Image
                source={fileSource(post.coverUrl)}
                style={{ width: "100%", aspectRatio: 16 / 9 }}
                resizeMode="cover"
              />
            </View>
          </PictureLink>
        )}
        {/* What the post says in short comes before the post, as a quiet button: not the next step. */}
        {post.summaryAvailable && <SummaryBlock postId={post.id} />}
        <RichText doc={post.body} selectable />
        {post.poll && <PollCard post={post} />}
        {card.showEngagement && (
          <PostActionRow
            liked={card.liked}
            onLike={card.toggleLike}
            showLikes={card.showLikes}
            showComments={card.showComments}
            totalReactions={card.totalReactions}
            commentCount={post.commentCount}
            onOpenPost={card.comment}
            onOpenReactions={card.openReactions}
          />
        )}
        {card.editing && <EditPostSheet post={post} onClose={card.closeEditor} />}
        <ReactionPickerModal open={card.pickingReaction} subjectType="post" subjectId={post.id} reactions={post.reactions} onClose={card.closeReactionPicker} />
        {card.showReactions && <ReactionBreakdownSheet subjectType="post" subjectId={post.id} onClose={card.closeReactions} />}
      </View>
    );
  }

  const visibleActions = card.actions.filter((action) => !action.hidden);
  const a11yActions = visibleActions.map((a) => ({ name: a.id, label: a.label }));
  const onA11yAction = ({ nativeEvent }: { nativeEvent: { actionName: string } }) => {
    visibleActions.find((a) => a.id === nativeEvent.actionName)?.onPress();
  };
  const previewMenu = visibleActions.map((action) => (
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
  ));

  const byline = [
    spaceName ?? "",
    ...post.topics.map((topic) => topic.name),
    card.shortRelativeTime,
    post.viaAgent ? t`via ${ph({ agent: post.viaAgent.displayName })}` : "",
  ];

  return (
    <View
      accessibilityActions={a11yActions}
      onAccessibilityAction={onA11yAction}
      style={{ paddingHorizontal: 20, paddingTop: 12, gap: 8, backgroundColor: colors.systemBackground }}
    >
      <ReviewBanner post={post} />
      {author && <PostByline post={post} author={author} pinned={!!post.pinnedAt} meta={byline} />}
      <StatusLabels tags={card.tags} pinnedShown={!!author} />
      <PreviewLink href={card.href} preview={false} menu={previewMenu}>
        {/* Link asChild (Slot) drops a function style: the press feedback goes on an inner View. */}
        <Pressable accessibilityRole="link" accessibilityLabel={post.title || t`View post`} accessibilityHint={cut ? t`Read more` : undefined} accessibilityActions={a11yActions} onAccessibilityAction={onA11yAction}>
          {({ pressed }) => (
            <View style={{ gap: 4, opacity: pressed ? PRESSED_OPACITY : 1 }}>
              {post.title ? (
                <Text numberOfLines={large ? 6 : 3} dynamicTypeRamp="headline" style={{ fontSize: 17, lineHeight: 22, fontWeight: "600", color: colors.label }}>
                  {post.title}
                </Text>
              ) : null}
              <RichText doc={post.body} excerptLines={3} media={!post.coverUrl} onExcerptCut={setCut} />
              {post.coverUrl && (
                <View style={{ marginTop: 8, borderRadius: RADIUS.container, borderCurve: "continuous", overflow: "hidden", backgroundColor: colors.surfaceSecondary }}>
                  <Image
                    source={fileSource(post.coverUrl)}
                    accessibilityLabel={post.title ? t`Cover of ${ph({ title: post.title })}` : t`Post cover`}
                    style={{ width: "100%", aspectRatio: 16 / 9 }}
                    resizeMode="cover"
                  />
                </View>
              )}
            </View>
          )}
        </Pressable>
      </PreviewLink>
      {post.event && <CardEvent postId={post.id} event={post.event} />}
      {post.poll && <PollCard post={post} />}
      {card.showEngagement ? (
        <View style={{ marginTop: -4 }}>
          <PostActionRow
            liked={card.liked}
            onLike={card.toggleLike}
            showLikes={card.showLikes}
            showComments={card.showComments}
            totalReactions={card.totalReactions}
            commentCount={post.commentCount}
            // The discussion line says when someone last spoke, so the row does not.
            lastCommentAt={!post.discussion && post.commentCount > 0 ? post.lastActivityAt : undefined}
            onOpenPost={card.comment}
            onOpenReactions={card.openReactions}
          />
        </View>
      ) : (
        <View style={{ height: 4 }} />
      )}
      {post.discussion && <DiscussionLine postId={post.id} discussion={post.discussion} />}
      {card.editing && <EditPostSheet post={post} onClose={card.closeEditor} />}
      <ReactionPickerModal open={card.pickingReaction} subjectType="post" subjectId={post.id} reactions={post.reactions} onClose={card.closeReactionPicker} />
      {card.showReactions && <ReactionBreakdownSheet subjectType="post" subjectId={post.id} onClose={card.closeReactions} />}
    </View>
  );
}

/** Draft, scheduled and pinned: a label when it changes what the reader can do. A byline already shows the pin. */
function StatusLabels({ tags, pinnedShown }: { tags: { id: string; label: string; icon: string }[]; pinnedShown: boolean }) {
  const shown = tags.filter((tag) => !(pinnedShown && tag.id === "pinned"));
  if (!shown.length) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {shown.map((tag) => (
        <Badge key={tag.id} icon={tag.icon}>
          {tag.label}
        </Badge>
      ))}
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
        <Text selectable allowFontScaling dynamicTypeRamp="subheadline" style={{ flex: 1, fontSize: 15, fontWeight: "600", color }}>{review.title}</Text>
      </View>
      {review.description && <Text selectable allowFontScaling dynamicTypeRamp="subheadline" style={{ fontSize: 15, color }}>{review.description}</Text>}
    </View>
  );
}

function SummaryBlock({ postId }: { postId: string }) {
  const { t } = useLingui();
  const colors = useColors();
  const { open, reveal, summary } = usePostSummary(postId);
  if (!open)
    return (
      <View style={{ alignItems: "flex-start" }}>
        <Button small variant="secondary" icon="sparkles" label={t`AI summary`} onPress={reveal} />
      </View>
    );
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Symbol name="sparkles" size={15} color={colors.secondaryLabel} />
        <Text allowFontScaling dynamicTypeRamp="footnote" style={{ flex: 1, fontSize: 13, color: colors.secondaryLabel }}>
          {summary.data ? `${t`AI summary`} · ${summaryBasis(summary.data)}` : t`AI summary`}
        </Text>
      </View>
      {summary.isLoading && (
        <View accessible accessibilityLabel={t`Writing the summary`} style={{ gap: 8 }}>
          {(["100%", "92%", "60%"] as const).map((width) => (
            <View key={width} style={{ width, height: 14, borderRadius: RADIUS.label, backgroundColor: colors.tertiarySystemFill }} />
          ))}
        </View>
      )}
      {summary.error && <Text selectable allowFontScaling dynamicTypeRamp="body" style={{ fontSize: 17, color: colors.destructive }}>{summary.error.message}</Text>}
      {summary.data && <Text selectable allowFontScaling dynamicTypeRamp="body" style={{ fontSize: 17, color: colors.label }}>{summary.data.summary}</Text>}
    </View>
  );
}
