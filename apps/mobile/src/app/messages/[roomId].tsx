import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";
import { FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DM_RESTRICTION_TEXT, flatPages, pageOptions } from "@terminus/client";
import { orpc } from "@/lib/api";
import { useChatPollInterval, useTyping } from "@/lib/chat-events";
import { conversationName } from "@/lib/chat-screens";
import { useColors } from "@/lib/colors";
import { confirmAction } from "@/lib/confirm";
import type { Conversation as Room } from "@/lib/types";
import { Composer, MessageItem, useChatRefresh } from "@/components/chat";
import { ListFooter } from "@/components/list-footer";
import { EmptyState, RestrictedAction, SkeletonRows } from "@/components/ui";
import { MoreMenu } from "@/components/more-menu";
import { Symbol } from "@/components/symbol";

const ios = process.env.EXPO_OS === "ios";

/** "小林 正在输入…" under the messages. */
function Typing({ roomId, room }: { roomId: string; room?: Room }) {
  const ids = useTyping(roomId);
  const me = useQuery(orpc.me.get.queryOptions());
  const c = useColors();
  const names = ids.filter((id) => id !== me.data?.id).map((id) => room?.participants.find((p) => p.id === id)?.displayName ?? "有人");
  if (!names.length) return null;
  return <Text className="px-4 pb-1 text-xs text-muted-foreground" style={ios ? { fontSize: 12, color: c.secondaryLabel } : undefined}>{names.length > 2 ? `${names.length} 人正在输入…` : `${names.join("、")} 正在输入…`}</Text>;
}

/** The writing area, or why I cannot write here. */
function Footer({ room, roomId, parentId }: { room?: Room; roomId: string; parentId?: string }) {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  if (room && !room.canWrite) {
    return (
      <View
        className={ios ? "p-3" : "border-t border-border p-3"}
        style={ios ? { paddingBottom: Math.max(insets.bottom, 12), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator, backgroundColor: colors.systemBackground } : undefined}
      >
        <RestrictedAction title="现在不能在这里发消息" reason={room.restriction ? DM_RESTRICTION_TEXT[room.restriction] : "加入空间后才能发消息"} blocked="发消息" />
      </View>
    );
  }
  return <Composer roomId={roomId} parentId={parentId} placeholder={parentId ? "回复话题" : "发消息"} />;
}

/** A thread: the first message and its replies, oldest first, with its own reply box. */
function Thread({ roomId, messageId, room }: { roomId: string; messageId: string; room?: Room }) {
  const c = useColors();
  const poll = useChatPollInterval(4000);
  const thread = useQuery({ ...orpc.chat.thread.queryOptions({ input: { messageId, limit: 100 } }), refetchInterval: poll, retry: false });
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: "话题" }} />
      {thread.isError ? (
        <EmptyState title="找不到这个话题" description="消息可能已被删除。" />
      ) : (
        <FlatList
          className="flex-1"
          contentContainerClassName={ios ? undefined : "gap-4 p-4"}
          contentContainerStyle={ios ? { gap: 6, paddingHorizontal: 12, paddingVertical: 12 } : undefined}
          keyboardDismissMode={ios ? "interactive" : undefined}
          keyboardShouldPersistTaps="handled"
          data={thread.data?.items ?? []}
          keyExtractor={(m) => m.id}
          ListHeaderComponent={
            thread.data ? (
              <View className="gap-3 border-b border-border pb-4" style={ios ? { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.separator, paddingBottom: 12, marginBottom: 6 } : undefined}>
                <MessageItem message={thread.data.root} inThread group={room?.kind !== "dm"} />
                <Text className="text-xs text-muted-foreground" style={ios ? { alignSelf: "center", fontSize: 12, color: c.secondaryLabel, fontVariant: ["tabular-nums"] } : undefined}>
                  {thread.data.root.replyCount} 条回复
                </Text>
              </View>
            ) : (
              <SkeletonRows count={2} />
            )
          }
          renderItem={({ item, index }) => <MessageItem message={item} inThread group={room?.kind !== "dm"} previous={index > 0 ? thread.data?.items[index - 1] : undefined} />}
        />
      )}
      <Typing roomId={roomId} room={room} />
      <Footer room={room} roomId={roomId} parentId={messageId} />
    </>
  );
}

/**
 * One conversation, newest at the bottom; the input sits above the keyboard. Live over the event stream (polling
 * when it is down), typing, reactions, threads (`thread` param), pins, edit, delete, mark unread and report.
 */
export default function Conversation() {
  const colors = useColors();
  const { roomId, thread } = useLocalSearchParams<{ roomId: string; thread?: string }>();
  const refresh = useChatRefresh();
  const me = useQuery(orpc.me.get.queryOptions());
  const poll = useChatPollInterval(4000);
  const conversation = useQuery({ ...orpc.chat.get.queryOptions({ input: { roomId } }), retry: false });
  const messages = useInfiniteQuery({ ...orpc.chat.messages.infiniteOptions({ input: (cursor) => ({ roomId, limit: 50, cursor }), ...pageOptions, select: flatPages }), refetchInterval: poll, enabled: !thread });
  const pins = useQuery({ ...orpc.chat.pins.queryOptions({ input: { roomId } }), enabled: !thread });
  const markRead = useMutation(orpc.chat.markRead.mutationOptions({ onSuccess: refresh }));
  const leave = useMutation(orpc.chat.leave.mutationOptions({ onSuccess: () => (refresh(), router.back()) }));
  const markReadMutate = markRead.mutate;
  const newest = messages.data?.items[0]?.id;
  useEffect(() => {
    if (newest) markReadMutate({ roomId });
  }, [newest, roomId, markReadMutate]);

  const c = conversation.data;
  const title = c ? conversationName(c, me.data?.id) : "";
  const other = c?.kind === "dm" ? c.participants.find((p) => p.id !== me.data?.id) : undefined;
  const openThread = (messageId: string) => router.push({ pathname: "/messages/[roomId]", params: { roomId, thread: messageId } });
  const pinned = pins.data?.items ?? [];
  const headerHeight = useHeaderHeight();
  const insets = useSafeAreaInsets();
  // A plain View: class names do not reach safe-area-context's SafeAreaView, which left the screen without a height
  // (the list collapsed and the input sat under the header). The keyboard offset is the bar above the screen. On iOS
  // the input bar adds the home-indicator inset itself only while the keyboard is down, so the bar sits right on the
  // keyboard instead of an inset's height above it.
  const items = messages.data?.items ?? [];
  return (
    <View className="flex-1 bg-background" style={ios ? { backgroundColor: colors.systemBackground } : { paddingBottom: insets.bottom }}>
      {/* Android draws edge to edge, so the window no longer resizes for the keyboard: pad on both platforms. */}
      <KeyboardAvoidingView className="flex-1" behavior="padding" keyboardVerticalOffset={headerHeight}>
        {conversation.isError ? (
          <>
            <Stack.Screen options={{ headerShown: true, title: "消息" }} />
            <EmptyState icon="bubble.left.and.bubble.right" title="找不到这个对话" description="你可能已离开这个群聊，或者没有权限查看。" action={ios ? undefined : { label: "返回", onPress: () => router.back() }} />
          </>
        ) : thread ? (
          <Thread roomId={roomId} messageId={thread} room={c} />
        ) : (
          <>
            <Stack.Screen
              options={{
                headerShown: true,
                title,
                headerRight: () => (
                  <MoreMenu
                    label="对话设置"
                    large
                    actions={[
                      { label: "查看空间", hidden: !c?.space, onPress: () => c?.space && router.push({ pathname: "/spaces/[spaceId]", params: { spaceId: c.space.id } }) },
                      { label: `查看 ${other?.displayName ?? ""} 的资料`, hidden: !other, onPress: () => other && router.push({ pathname: "/members/[actorId]", params: { actorId: other.id } }) },
                      { label: "全部标为已读", onPress: () => markRead.mutate({ roomId }) },
                      { label: "私信与屏蔽设置", hidden: c?.kind !== "dm", onPress: () => router.push("/settings/messages") },
                      { label: "退出群聊", danger: true, hidden: c?.kind !== "group", onPress: () => confirmAction("退出这个群聊？", "退出后看不到之后的消息。", "退出", () => leave.mutate({ roomId })) },
                    ]}
                  />
                ),
              }}
            />
            {pinned.length > 0 && (
              <Pressable
                accessibilityRole="button"
                onPress={() => openThread(pinned[0]!.id)}
                className="flex-row items-center gap-2 border-b border-border bg-muted/50 px-4 py-2"
                style={ios ? ({ pressed }) => ({ minHeight: 44, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.separator, backgroundColor: pressed ? colors.systemFill : colors.secondarySystemBackground }) : undefined}
              >
                <Symbol name="pin.fill" size={ios ? 13 : 12} color={ios ? colors.systemOrange : colors.secondaryLabel} />
                <Text className="text-xs text-muted-foreground" style={ios ? { fontSize: 13, fontWeight: "600", color: colors.secondaryLabel } : undefined}>
                  {pinned.length > 1 ? `${pinned.length} 条置顶` : "置顶"}
                </Text>
                <Text numberOfLines={1} className="flex-1 text-sm text-foreground" style={ios ? { fontSize: 15, color: colors.label } : undefined}>
                  {pinned[0]!.bodyText}
                </Text>
                {ios && <Symbol name="chevron.right" size={12} weight="semibold" color={colors.tertiaryLabel} />}
              </Pressable>
            )}
            <FlatList
              inverted
              className="flex-1"
              contentContainerClassName={ios ? undefined : "gap-4 p-4"}
              contentContainerStyle={ios ? { gap: 6, paddingHorizontal: 12, paddingVertical: 12 } : undefined}
              keyboardDismissMode={ios ? "interactive" : undefined}
              keyboardShouldPersistTaps="handled"
              data={items}
              keyExtractor={(m) => m.id}
              // Inverted: the end of the list is the oldest message, so reaching it loads earlier history.
              onEndReached={() => messages.hasNextPage && !messages.isFetchingNextPage && !messages.isFetchNextPageError && void messages.fetchNextPage()}
              onEndReachedThreshold={0.6}
              ListFooterComponent={<ListFooter loading={messages.isFetchingNextPage} failed={messages.isFetchNextPageError} onRetry={() => void messages.fetchNextPage()} />}
              ListEmptyComponent={
                messages.isPending ? (
                  <SkeletonRows count={3} />
                ) : (
                  <Text className="py-10 text-center text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: colors.secondaryLabel } : undefined}>
                    还没有消息，打个招呼吧。
                  </Text>
                )
              }
              renderItem={({ item: m, index }) => <MessageItem message={m} onOpenThread={() => openThread(m.id)} group={c?.kind !== "dm"} previous={items[index + 1]} />}
            />
            <Typing roomId={roomId} room={c} />
            <Footer room={c} roomId={roomId} />
          </>
        )}
      </KeyboardAvoidingView>
    </View>
  );
}
