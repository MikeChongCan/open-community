import { plural } from "@lingui/core/macro";
import { ChatTitle } from "@/components/chat-title";
import { useLingui } from "@lingui/react/macro";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";
import { FlatList, KeyboardAvoidingView, Pressable, StyleSheet, Text, View } from "react-native";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DM_RESTRICTION_TEXT, flatPages, pageOptions, previewText } from "@terminus/client";
import { client, orpc } from "@/lib/api";
import { useChatPollInterval, useTyping } from "@/lib/chat-events";
import { conversationName } from "@/lib/chat-screens";
import { useColors } from "@/lib/colors";
import { confirmAction, notice } from "@/lib/confirm";
import { haptics } from "@/lib/haptics";
import type { Conversation as Room } from "@/lib/types";
import { Composer, MessageItem, useChatRefresh } from "@/components/chat";
import { Outbox } from "@/components/chat-outbox";
import { useOutbox } from "@/lib/outbox-store";
import { ListFooter } from "@/components/list-footer";
import { EmptyState, ErrorState, RestrictedAction, SkeletonRows } from "@/components/ui";
import { MoreMenu } from "@/components/more-menu";
import { Symbol } from "@/components/symbol";
import { isGone, pageError } from "@/lib/screen-state";

const ios = process.env.EXPO_OS === "ios";

/** "Lin is typing…" under the messages. */
function Typing({ roomId, room }: { roomId: string; room?: Room }) {
  const { t } = useLingui();
  const ids = useTyping(roomId);
  const me = useQuery(orpc.me.get.queryOptions());
  const c = useColors();
  const names = ids.filter((id) => id !== me.data?.id).map((id) => room?.participants.find((p) => p.id === id)?.displayName ?? t`Someone`);
  if (!names.length) return null;
  const count = names.length;
  const [first = "", second = ""] = names;
  const text = count === 1 ? t`${first} is typing…` : count === 2 ? t`${first} and ${second} are typing…` : plural(count, { one: "# person is typing…", other: "# people are typing…" });
  return <Text className="px-4 pb-1 text-xs text-muted-foreground" style={ios ? { fontSize: 13, color: c.secondaryLabel } : undefined}>{text}</Text>;
}

/** The writing area, or why I cannot write here. */
function Footer({ room, roomId, parentId, empty }: { room?: Room; roomId: string; parentId?: string; empty?: boolean }) {
  const { t } = useLingui();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  if (room && !room.canWrite) {
    return (
      <View
        className={ios ? "p-3" : "border-t border-border p-3"}
        style={ios ? { paddingBottom: Math.max(insets.bottom, 12), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator, backgroundColor: colors.systemBackground } : undefined}
      >
        <RestrictedAction title={t`You can't send messages here right now`} reason={room.restriction ? DM_RESTRICTION_TEXT[room.restriction] : t`Join the space to send messages`} blocked={t`Send messages`} />
      </View>
    );
  }
  return <Composer roomId={roomId} parentId={parentId} empty={empty} placeholder={parentId ? t`Reply in thread` : t`Send a message`} />;
}

/** A thread: the first message and its replies, oldest first, with its own reply box. */
function Thread({ roomId, messageId, room }: { roomId: string; messageId: string; room?: Room }) {
  const { t } = useLingui();
  const c = useColors();
  const poll = useChatPollInterval(4000);
  const thread = useQuery({ ...orpc.chat.thread.queryOptions({ input: { messageId, limit: 100 } }), refetchInterval: poll, retry: false });
  const queryClient = useQueryClient();
  const refresh = useChatRefresh();
  const follow = useMutation(
    orpc.chat.followThread.mutationOptions({
      onSuccess: (r) => (refresh(), notice(r.following ? t`Following the thread. New replies will show up in Threads.` : t`Unfollowed the thread`)),
      onError: (e) => notice(e.message),
    }),
  );
  // Seeing a followed thread reads it; keyed on the latest reply, so polling does not read it again.
  const rootId = thread.data?.root.id;
  const latestReply = thread.data?.items.at(-1)?.id;
  const following = thread.data?.following;
  useEffect(() => {
    if (!rootId || !latestReply || !following) return;
    client.chat.markThreadRead({ messageId: rootId }).then(() => queryClient.invalidateQueries({ queryKey: orpc.chat.threads.key() }), () => {});
  }, [rootId, latestReply, following, queryClient]);
  return (
    <>
      <Stack.Screen
        options={{
          headerShown: true,
          title: t`Thread`,
          headerRight: () =>
            thread.data ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={thread.data.following ? t`Unfollow thread` : t`Follow thread`}
                accessibilityState={{ selected: thread.data.following }}
                disabled={follow.isPending}
                hitSlop={8}
                onPress={() => {
                  haptics.selection();
                  follow.mutate({ messageId: thread.data.root.id, following: !thread.data.following });
                }}
                className="size-11 items-center justify-center"
              >
                <Symbol name={thread.data.following ? "bell.fill" : "bell"} size={20} color={thread.data.following ? c.tint : c.secondaryLabel} />
              </Pressable>
            ) : null,
        }}
      />
      {pageError(thread) ? (
        isGone(thread.error) ? <EmptyState title={t`Thread not found`} description={t`The message may have been deleted.`} /> : <ErrorState error={thread.error} onRetry={() => void thread.refetch()} />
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
                <MessageItem message={thread.data.root} inThread group={room?.kind !== "dm"} bubbles={room?.kind !== "space"} />
                <Text className="text-xs text-muted-foreground" style={ios ? { alignSelf: "center", fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] } : undefined}>
                  {plural(thread.data.root.replyCount, { one: "# reply", other: "# replies" })}
                </Text>
              </View>
            ) : (
              <SkeletonRows of={thread} count={2} />
            )
          }
          renderItem={({ item, index }) => <MessageItem message={item} inThread group={room?.kind !== "dm"} bubbles={room?.kind !== "space"} previous={index > 0 ? thread.data?.items[index - 1] : undefined} />}
          ListFooterComponent={<Outbox roomId={roomId} parentId={messageId} />}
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
  const { t } = useLingui();
  const colors = useColors();
  const { roomId, thread } = useLocalSearchParams<{ roomId: string; thread?: string }>();
  const refresh = useChatRefresh();
  const me = useQuery(orpc.me.get.queryOptions());
  const poll = useChatPollInterval(4000);
  const conversation = useQuery({ ...orpc.chat.get.queryOptions({ input: { roomId } }), retry: false });
  const messages = useInfiniteQuery({ ...orpc.chat.messages.infiniteOptions({ input: (cursor) => ({ roomId, limit: 50, cursor }), ...pageOptions, select: flatPages }), refetchInterval: poll, enabled: !thread });
  // A first message still on its way, or not sent: the conversation is not empty to the one who wrote it.
  const unsent = useOutbox(roomId).items.length > 0;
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
  const otherName = other?.displayName ?? "";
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
        {pageError(conversation) ? (
          <>
            <Stack.Screen options={{ headerShown: true, title: t`Messages` }} />
            {isGone(conversation.error) ? (
              <EmptyState icon="bubble.left.and.bubble.right" title={t`Conversation not found`} description={t`You may have left this group chat, or you don't have permission to see it.`} action={ios ? undefined : { label: t`Back`, onPress: () => router.back() }} />
            ) : (
              <ErrorState error={conversation.error} onRetry={() => void conversation.refetch()} />
            )}
          </>
        ) : thread ? (
          <Thread roomId={roomId} messageId={thread} room={c} />
        ) : (
          <>
            <Stack.Screen
              options={{
                headerShown: true,
                title,
                // A direct message shows who it is with; other rooms keep their name.
                headerTitle: other ? () => <ChatTitle other={other} /> : undefined,
                headerRight: () => (
                  <MoreMenu
                    label={t`Conversation settings`}
                    large
                    actions={[
                      { label: t`View space`, hidden: !c?.space, onPress: () => c?.space && router.push({ pathname: "/spaces/[spaceId]", params: { spaceId: c.space.id } }) },
                      { label: t`View ${otherName}'s profile`, hidden: !other, onPress: () => other && router.push({ pathname: "/members/[actorId]", params: { actorId: other.id } }) },
                      { label: t`Mark all as read`, onPress: () => markRead.mutate({ roomId }) },
                      { label: t`Messages and blocking settings`, hidden: c?.kind !== "dm", onPress: () => router.push("/settings/messages") },
                      { label: t`Leave group chat`, danger: true, hidden: c?.kind !== "group", onPress: () => confirmAction(t`Leave this group chat?`, t`You won't see any messages sent after you leave.`, t`Leave`, () => leave.mutate({ roomId })) },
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
                  {pinned.length > 1 ? plural(pinned.length, { one: "# pinned", other: "# pinned" }) : t({ message: "Pinned", context: "status" })}
                </Text>
                <Text numberOfLines={1} className="flex-1 text-sm text-foreground" style={ios ? { fontSize: 15, color: colors.label } : undefined}>
                  {previewText(pinned[0]!.bodyText) || t`Attachment`}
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
              // Inverted: the header is the newest end.
              ListHeaderComponent={<Outbox roomId={roomId} />}
              ListFooterComponent={<ListFooter loading={messages.isFetchingNextPage} failed={messages.isFetchNextPageError} onRetry={() => void messages.fetchNextPage()} />}
              ListEmptyComponent={
                messages.isPending ? (
                  <SkeletonRows of={messages} count={3} />
                ) : unsent ? undefined : (
                  <Text className="py-10 text-center text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: colors.secondaryLabel } : undefined}>
                    {t`No messages yet. Say hello!`}
                  </Text>
                )
              }
              renderItem={({ item: m, index }) => <MessageItem message={m} onOpenThread={() => openThread(m.id)} group={c?.kind !== "dm"} bubbles={c?.kind !== "space"} previous={items[index + 1]} />}
            />
            <Typing roomId={roomId} room={c} />
            <Footer room={c} roomId={roomId} empty={messages.isSuccess && items.length === 0} />
          </>
        )}
      </KeyboardAvoidingView>
    </View>
  );
}
