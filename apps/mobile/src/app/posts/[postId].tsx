import { useQuery } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { orpc } from "@/lib/api";
import { useColors, useGroupedHeader } from "@/lib/colors";
import type { Comment } from "@/lib/types";
import { RevealHighlight } from "@/components/comment-hooks";
import { CommentBar, Comments, FirstReplyBanner } from "@/components/comments";
import { PostCard } from "@/components/post-card";
import { Symbol } from "@/components/symbol";
import { EmptyState, ErrorState, Notice, RestrictedAction, SkeletonRows } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";

/**
 * A post with its comments. Opened from the first-reply notification (`reply`), the reply is highlighted with quick
 * responses (key moment 3); opened at a comment (`comment`, from saved items), that comment is highlighted. Either
 * way the screen scrolls to it. Private posts say why they cannot be read. iOS: grouped background, the space name only
 * in the navigation bar, and the comment bar pinned above the keyboard.
 */
export default function PostScreen() {
  const { postId, reply, comment } = useLocalSearchParams<{ postId: string; reply?: string; comment?: string }>();
  const highlightId = reply ?? comment;
  const scrollRef = useRef<ScrollView>(null);
  const contentRef = useRef<View>(null!);
  const reveal = useCallback((view: View | null) => {
    if (!view) return;
    requestAnimationFrame(() => {
      if (contentRef.current) view.measureLayout(contentRef.current, (_x, y) => scrollRef.current?.scrollTo({ y: Math.max(0, y - 96), animated: true }));
    });
  }, []);
  const c = useColors();
  const groupedHeader = useGroupedHeader();
  const post = useQuery({ ...orpc.posts.get.queryOptions({ input: { postId } }), retry: false });
  const me = useQuery(orpc.me.get.queryOptions());
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  const [replyTo, setReplyTo] = useState<Comment | null>(null);
  const [barHeight, setBarHeight] = useState(0);
  const p = post.data;
  const code = (post.error as { code?: string } | null)?.code;
  const spaceName = p ? spaces.data?.spaces.find((s) => s.id === p.spaceId)?.name : undefined;
  const showComments = !!p && p.status === "published" && (!p.commentsHidden || p.canModerate);
  const commentsDisabled = !!p && (p.commentsClosed || p.commentsHidden) && !p.canModerate;
  // iOS writes comments in the bar at the bottom; elsewhere the comment list opens its sheet.
  const bar = !!CommentBar && showComments && !commentsDisabled;
  return (
    <>
      <ScrollView
        ref={scrollRef}
        innerViewRef={contentRef}
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        className={ios ? undefined : "flex-1 bg-background"}
        style={ios ? { flex: 1, backgroundColor: c.systemGroupedBackground } : undefined}
        contentContainerClassName={ios ? undefined : "gap-5 p-4 pb-16"}
        contentContainerStyle={ios ? { gap: 20, padding: 16, paddingBottom: (bar ? barHeight : 0) + 24 } : undefined}
        scrollIndicatorInsets={bar ? { bottom: barHeight } : undefined}
      >
        {code === "FORBIDDEN" ? (
          <RestrictedAction title="这篇帖子在私密空间里" reason="加入这个空间后才能查看。可以在空间列表里找到它并申请加入。" blocked="查看帖子" action={{ label: "浏览空间", onPress: () => router.push("/spaces") }} />
        ) : code === "NOT_FOUND" ? (
          <EmptyState title="找不到这篇帖子" description="它可能已被删除。" />
        ) : post.error ? (
          <ErrorState error={post.error} onRetry={() => post.refetch()} />
        ) : !p ? (
          <SkeletonRows count={3} />
        ) : (
          <>
            {process.env.EXPO_OS === "web" && spaceName && (
              <Pressable accessibilityRole="link" onPress={() => router.push({ pathname: "/spaces/[spaceId]", params: { spaceId: p.spaceId } })} className="flex-row items-center gap-1">
                <Symbol name="chevron.left" size={14} color={c.secondaryLabel} />
                <Text className="text-sm text-muted-foreground">{spaceName}</Text>
              </Pressable>
            )}
            {reply && <FirstReplyBanner postId={p.id} commentId={reply} />}
            <PostCard post={p} detail />
            {showComments && (
              <View className="gap-4">
                {p.commentsHidden && <Notice>评论区已对成员隐藏，只有管理员和版主能看到。</Notice>}
                {p.commentsClosed && <Notice>评论已关闭。已有的评论会保留，但不能再发表新评论。</Notice>}
                <RevealHighlight value={reveal}>
                  <Comments
                    postId={p.id}
                    disabled={commentsDisabled}
                    highlightId={highlightId}
                    answer={{ acceptedCommentId: p.acceptedCommentId, canAccept: me.data?.kind === "human" && (p.canModerate || p.author.id === me.data.id) }}
                    onReply={bar ? setReplyTo : undefined}
                  />
                </RevealHighlight>
              </View>
            )}
          </>
        )}
      </ScrollView>
      {bar && CommentBar && p && <CommentBar postId={p.id} replyTo={replyTo} onCancelReply={() => setReplyTo(null)} onHeight={setBarHeight} />}
      <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: spaceName ?? "帖子" }} />
    </>
  );
}
