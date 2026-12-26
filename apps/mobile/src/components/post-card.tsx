import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { router } from "expo-router";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { AndroidActionPill, HeaderCircleButton, PushedNavHeader } from "@/components/community-hub";
import { DiscussionLine } from "@/components/discussion-line";
import { CardEvent } from "@/components/events";
import { MoreMenu } from "@/components/more-menu";
import { Image } from "@/components/photo";
import { PictureLink } from "@/components/picture-link";
import { PollCard } from "@/components/poll";
import { EditPostSheet } from "@/components/post-card-editor";
import { getPostReview, summaryBasis, usePostCard, usePostSummary, type PostCardProps } from "@/components/post-card-hooks";
import { PostActionRow } from "@/components/post-action-row";
import { PostByline } from "@/components/post-byline";
import { ReactionBreakdownSheet, ReactionPickerModal } from "@/components/reactions";
import { RichText } from "@/components/rich-text";
import { Symbol } from "@/components/symbol";
import { ActionSheet, Badge, Button, Notice } from "@/components/ui";
import { fileSource } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { RADIUS } from "@/lib/style";
import type { Post } from "@/lib/types";

export { useBookmark } from "@/components/post-card-hooks";

const android = process.env.EXPO_OS === "android";

/** The state layer of a pressed text block, drawn over its picture too. */
function useRipple() {
  const c = useColors();
  return { color: `${c.label as string}1F`, foreground: true };
}

/**
 * Flat, edge-to-edge post row (feed or space) or post detail reading canvas (Android/web).
 * List rows omit visible per-row ⋮ buttons; all post actions remain reachable via long-press menu,
 * TalkBack `accessibilityActions`, and the post detail toolbar.
 */
export function PostCard({ post, detail = false, spaceName, variant = "feed", onComment, navTitle = "", navScrolled, onTitleLayout }: PostCardProps) {
  const { t } = useLingui();
  const c = useColors();
  const card = usePostCard({ post, detail, spaceName, onComment });
  const [cut, setCut] = useState(false);
  const { author } = card;
  const ripple = useRipple();
  const [menuOpen, setMenuOpen] = useState(false);

  if (detail) {
    return (
      <View style={{ paddingHorizontal: 20, gap: 16, backgroundColor: c.systemBackground }}>
        <PushedNavHeader
          title={navTitle}
          scrolled={navScrolled}
          right={
            <AndroidActionPill
              first={
                card.published ? (
                  <HeaderCircleButton
                    icon={post.bookmarked ? "bookmark.fill" : "bookmark"}
                    label={post.bookmarked ? t`Unsave` : t({ message: "Save", context: "bookmark" })}
                    tintColor={post.bookmarked ? c.tint : undefined}
                    onPress={card.bookmark.toggle}
                  />
                ) : undefined
              }
              second={<MoreMenu large circular actions={card.actions} />}
            />
          }
        />
        <ReviewBanner post={post} />
        <View style={{ gap: 10 }} onLayout={onTitleLayout}>
          {spaceName ? (
            <Pressable
              accessibilityRole="link"
              hitSlop={{ left: 8, right: 8 }}
              onPress={() => router.push({ pathname: "/spaces/[spaceId]", params: { spaceId: post.spaceId } })}
              android_ripple={ripple}
              style={{ alignSelf: "flex-start", minWidth: 48, minHeight: 48, justifyContent: "center", marginVertical: -15 }}
            >
              <Text allowFontScaling style={{ fontSize: android ? 14 : 13, lineHeight: 18, fontWeight: "500", color: c.secondaryLabel }}>
                {spaceName}
              </Text>
            </Pressable>
          ) : null}
          {post.title ? (
            <Text selectable allowFontScaling style={{ fontSize: 22, lineHeight: 30, fontWeight: "700", color: c.label }}>
              {post.title}
            </Text>
          ) : null}
          {author ? (
            <PostByline
              post={post}
              author={author}
              pinned={!!post.pinnedAt}
              meta={[card.detailDate, ...post.topics.map((topic) => topic.name), post.viaAgent ? t`via ${ph({ agent: post.viaAgent.displayName })}` : ""]}
            />
          ) : null}
        </View>
        <StatusLabels tags={card.tags} pinnedShown={!!author} />
        {post.coverUrl && (
          <PictureLink src={post.coverUrl} label={t`Post cover`}>
            <Image
              source={fileSource(post.coverUrl)}
              style={{ width: "100%", aspectRatio: 16 / 9, borderRadius: RADIUS.container, borderCurve: "continuous", backgroundColor: c.surfaceSecondary }}
              resizeMode="cover"
            />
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

  const visibleActions = card.actions.filter((a) => !a.hidden);
  const a11yActions = visibleActions.map((a) => ({ name: a.id, label: a.label }));
  const onA11yAction = ({ nativeEvent }: { nativeEvent: { actionName: string } }) => {
    visibleActions.find((a) => a.id === nativeEvent.actionName)?.onPress();
  };
  const openLongPressMenu = () => {
    haptics.light();
    setMenuOpen(true);
  };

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
      style={{ paddingHorizontal: 20, paddingTop: 12, gap: 8, backgroundColor: c.systemBackground }}
    >
      <ReviewBanner post={post} />
      {author && <PostByline post={post} author={author} pinned={!!post.pinnedAt} meta={byline} />}
      <StatusLabels tags={card.tags} pinnedShown={!!author} />
      <Pressable accessibilityRole="link" accessibilityHint={cut ? t`Read more` : undefined} onPress={card.open} onLongPress={openLongPressMenu} android_ripple={ripple} style={{ gap: 4 }}>
        {post.title ? (
          <Text allowFontScaling style={{ fontSize: 17, lineHeight: 24, fontWeight: "600", color: c.label }}>
            {post.title}
          </Text>
        ) : null}
        <RichText doc={post.body} excerptLines={3} media={!post.coverUrl} onExcerptCut={setCut} />
        {post.coverUrl && (
          <Image
            source={fileSource(post.coverUrl)}
            style={{ marginTop: 8, width: "100%", aspectRatio: 16 / 9, borderRadius: RADIUS.container, borderCurve: "continuous", backgroundColor: c.surfaceSecondary }}
            resizeMode="cover"
          />
        )}
      </Pressable>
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
      <ActionSheet open={menuOpen} onClose={() => setMenuOpen(false)} actions={card.actions} />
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
        <Badge key={tag.id} icon={tag.id === "pinned" ? "pin.fill" : undefined}>
          {tag.label}
        </Badge>
      ))}
    </View>
  );
}

/** "AI summary" (post detail): for long posts or busy discussions, built from what every reader sees. */
function SummaryBlock({ postId }: { postId: string }) {
  const { t } = useLingui();
  const { open, reveal, summary } = usePostSummary(postId);
  const c = useColors();
  if (!open)
    return (
      <View style={{ alignItems: "flex-start" }}>
        <Button small variant="secondary" icon="sparkles" label={t`AI summary`} onPress={reveal} />
      </View>
    );
  return (
    <View style={{ gap: 6, borderRadius: RADIUS.container, backgroundColor: c.surfaceSecondary, paddingHorizontal: 16, paddingVertical: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Symbol name="sparkles" size={14} color={c.secondaryLabel} />
        <Text allowFontScaling style={{ flex: 1, fontSize: 13, fontWeight: "500", color: c.secondaryLabel }}>
          {summary.data ? `${t`AI summary`} · ${summaryBasis(summary.data)}` : t`AI summary`}
        </Text>
      </View>
      {summary.isLoading && <View style={{ height: 40, borderRadius: RADIUS.label, backgroundColor: c.systemFill }} />}
      {summary.error && <Text style={{ fontSize: 14, color: c.destructive }}>{summary.error.message}</Text>}
      {summary.data && <Text selectable allowFontScaling style={{ fontSize: 15, lineHeight: 22, color: c.label }}>{summary.data.summary}</Text>}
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
