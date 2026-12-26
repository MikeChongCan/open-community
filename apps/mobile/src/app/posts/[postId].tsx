import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { RevealHighlight } from "@/components/comment-hooks";
import { DiscussionFrame, useDiscussion } from "@/components/discussion";
import { CommentBar, Comments, FirstReplyBanner } from "@/components/comments";
import { BottomEdgeScrim } from "@/components/bottom-fade";
import { Hairline, PushedNavHeader, useScrollBottomInset } from "@/components/community-hub";
import { PostCard } from "@/components/post-card";
import { EmptyState, ErrorState, Notice, PostSkeletons, RestrictedAction } from "@/components/ui";
import { useScrollTitle } from "@/lib/scroll-title";
import { pageError } from "@/lib/screen-state";

const ios = process.env.EXPO_OS === "ios";

/**
 * A post with its comments on a flat reading canvas (20 pt side insets, systemBackground).
 * On iOS the comment bar floats above the keyboard; on Android/web it sits docked below the ScrollView and clears the
 * system navigation bar.
 */
export default function PostScreen() {
  const { t } = useLingui();
  const { postId, reply, comment, write, comments } = useLocalSearchParams<{ postId: string; reply?: string; comment?: string; write?: string; comments?: string }>();
  const highlightId = reply ?? comment;
  const { inputRef, reply: replyTo, reveal, scroll, section, showComments: goToComments, writing, marked, onSent } = useDiscussion(postId, { highlightId, write: !!write, atComments: !!comments });
  const c = useColors();
  const insets = useSafeAreaInsets();
  const bottomInset = useScrollBottomInset();
  const post = useQuery({ ...orpc.posts.get.queryOptions({ input: { postId } }), retry: false });
  const me = useQuery(orpc.me.get.queryOptions());
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  const [barHeight, setBarHeight] = useState(0);
  const p = post.data;
  const { title: navTitle, scrolled, onTitleLayout, scroll: titleScroll } = useScrollTitle(p?.title ?? "");
  const code = (post.error as { code?: string } | null)?.code;
  const spaceName = p ? spaces.data?.spaces.find((s) => s.id === p.spaceId)?.name : undefined;
  const showComments = !!p && p.status === "published" && (!p.commentsHidden || p.canModerate);
  const commentsDisabled = !!p && (p.commentsClosed || p.commentsHidden) && !p.canModerate;
  const bar = showComments && !commentsDisabled;
  const effectiveBarHeight = barHeight > 0 ? barHeight : 64 + Math.max(insets.bottom, 12);
  const scrollBottom = ios ? (bar ? effectiveBarHeight + insets.bottom + 16 : bottomInset) : bar ? 24 : bottomInset;
  return (
    <DiscussionFrame>
    <View style={{ flex: 1, backgroundColor: c.systemBackground }}>
      {!p && <PushedNavHeader title="" />}
      <ScrollView
        {...scroll}
        {...titleScroll}
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets={ios}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1, backgroundColor: c.systemBackground }}
        contentContainerStyle={{ gap: 20, paddingTop: ios ? 8 : 12, paddingBottom: scrollBottom }}
        scrollIndicatorInsets={ios && bar ? { bottom: effectiveBarHeight } : undefined}
      >
        {code === "FORBIDDEN" ? (
          <View style={{ paddingHorizontal: 20 }}>
            <RestrictedAction title={t`This post is in a private space`} reason={t`Join the space to see it. You can find it in the space list and ask to join.`} blocked={t`View post`} action={{ label: t`Browse spaces`, onPress: () => router.navigate("/spaces") }} />
          </View>
        ) : code === "NOT_FOUND" ? (
          <EmptyState title={t`Post not found`} description={t`It may have been deleted.`} />
        ) : pageError(post) ? (
          <ErrorState error={post.error} onRetry={() => post.refetch()} />
        ) : !p ? (
          <PostSkeletons of={post} count={1} />
        ) : (
          <>
            {reply && (
              <View style={{ paddingHorizontal: 20 }}>
                <FirstReplyBanner postId={p.id} commentId={reply} canReply={bar} />
              </View>
            )}
            <PostCard post={p} detail spaceName={spaceName} onComment={bar ? goToComments : undefined} navTitle={navTitle} navScrolled={scrolled} onTitleLayout={onTitleLayout} />
            {showComments && (
              <View ref={section} collapsable={false} style={{ gap: 16 }}>
                <Hairline />
                {p.commentsHidden && (
                  <View style={{ paddingHorizontal: 20 }}>
                    <Notice>{t`Comments are hidden from members. Only admins and moderators can see them.`}</Notice>
                  </View>
                )}
                {p.commentsClosed && (
                  <View style={{ paddingHorizontal: 20 }}>
                    <Notice>{t`Comments are closed. Existing comments stay, but no new ones can be posted.`}</Notice>
                  </View>
                )}
                <RevealHighlight value={reveal}>
                  <Comments
                    postId={p.id}
                    disabled={commentsDisabled}
                    highlightId={marked}
                    answer={{ acceptedCommentId: p.acceptedCommentId, canAccept: me.data?.kind === "human" && (p.canModerate || p.author?.id === me.data.id), asked: p.author?.id === me.data?.id }}
                    onReply={replyTo}
                  />
                </RevealHighlight>
              </View>
            )}
          </>
        )}
      </ScrollView>
      {bar && p ? <CommentBar postId={p.id} inputRef={inputRef} autoFocus={writing} onHeight={setBarHeight} onSent={onSent} /> : <BottomEdgeScrim mode="nav" />}
    </View>
    </DiscussionFrame>
  );
}
