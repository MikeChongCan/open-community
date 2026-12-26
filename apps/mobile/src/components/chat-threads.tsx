import { plural, t as tr } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { formatChatTime, previewText } from "@terminus/client";
import { router } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { orpc } from "@/lib/api";
import { useChatPollInterval } from "@/lib/chat-events";
import { conversationName } from "@/lib/chat-screens";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import type { ChatThread } from "@/lib/types";
import { RADIUS, RIPPLE } from "@/lib/style";
import { ActorAvatar } from "@/components/actor";
import { Symbol } from "@/components/symbol";

const ios = process.env.EXPO_OS === "ios";

/** Filter labels, read at render time (getters) so they follow the active language. */
export const THREAD_FILTERS = {
  get all() {
    return tr`All`;
  },
  get unread() {
    return tr({ message: "Unread", context: "filter" });
  },
};
export type ThreadFilter = keyof typeof THREAD_FILTERS;

/** The thread inbox, a page at a time; live over the event stream, polled when it is down. */
export function useThreads(filter: ThreadFilter) {
  const poll = useChatPollInterval(5000);
  return useInfiniteQuery({
    ...orpc.chat.threads.infiniteOptions({
      input: (cursor: string | undefined) => ({ filter, limit: 20, cursor }),
      initialPageParam: undefined,
      getNextPageParam: (last) => last.nextCursor ?? undefined,
    }),
    refetchInterval: poll,
  });
}

/** How many followed threads have unread replies (for the Threads row's badge). */
export function useUnreadThreads() {
  const poll = useChatPollInterval(5000);
  const q = useQuery({ ...orpc.chat.unreadThreads.queryOptions(), refetchInterval: poll });
  return q.data?.unreadThreads ?? 0;
}

export const openThread = (t: ChatThread) => router.push({ pathname: "/messages/[roomId]", params: { roomId: t.conversation.id, thread: t.root.id } });

function Badge({ count }: { count: number }) {
  const c = useColors();
  if (count <= 0) return null;
  return (
    <View style={{ minWidth: 22, height: 22, paddingHorizontal: 7, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: c.tint }}>
      <Text style={{ fontSize: 13, fontWeight: "600", color: c.onPrimary, fontVariant: ["tabular-nums"] }}>{count > 99 ? "99+" : count}</Text>
    </View>
  );
}

/** The Threads row at the top of Messages: opens the thread inbox, with the number of threads that have unread replies. */
export function ThreadsEntry() {
  const c = useColors();
  const { t } = useLingui();
  const unread = useUnreadThreads();
  return (
    <Pressable android_ripple={RIPPLE}
      accessibilityRole="link"
      accessibilityLabel={unread ? t`Threads, ${unread} with new replies` : t`Threads`}
      onPress={() => {
        haptics.selection();
        router.push("/messages/threads");
      }}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 52,
        marginHorizontal: 16,
        marginBottom: 8,
        paddingHorizontal: 12,
        borderRadius: RADIUS.container,
        borderCurve: "continuous",
        backgroundColor: pressed ? c.systemFill : c.secondarySystemBackground,
      })}
    >
      <Symbol name="bubble.left.and.bubble.right" size={20} color={c.secondaryLabel} />
      <View style={{ flex: 1 }}>
        <Text dynamicTypeRamp="body" style={{ fontSize: 17, fontWeight: "500", color: c.label }}>{t`Threads`}</Text>
        <Text dynamicTypeRamp="footnote" numberOfLines={1} style={{ fontSize: 13, color: c.secondaryLabel }}>{t`All the threads you're in or following`}</Text>
      </View>
      <Badge count={unread} />
      <Symbol name="chevron.right" size={13} color={c.tertiaryLabel} />
    </Pressable>
  );
}

/** One thread: where it is, who started it and what, the latest reply, reply count and unread replies. */
export function ThreadRow({ thread: th, myId }: { thread: ChatThread; myId?: string }) {
  const c = useColors();
  const { t } = useLingui();
  const room = th.conversation;
  const where = conversationName(room, myId);
  const unread = th.unreadCount > 0;
  const author = th.root.author.displayName;
  const replier = th.lastReply.author.displayName;
  const text = th.root.deleted ? t`Message deleted` : previewText(th.root.bodyText) || t`Attachment`;
  const replyCount = th.replyCount;
  const replies = plural(replyCount, { one: "# reply", other: "# replies" });
  const unreadCount = th.unreadCount;
  const rowLabel = unread ? t`${where}, ${author}: ${text}, ${replies}, ${unreadCount} unread` : t`${where}, ${author}: ${text}, ${replies}`;
  return (
    <Pressable android_ripple={RIPPLE}
      accessibilityRole="link"
      accessibilityLabel={rowLabel}
      onPress={() => {
        haptics.selection();
        openThread(th);
      }}
      style={({ pressed }) => ({
        gap: 8,
        paddingHorizontal: 16,
        paddingVertical: 12,
        backgroundColor: pressed ? c.systemFill : ios ? c.secondarySystemGroupedBackground : c.systemBackground,
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {room.space ? <Text allowFontScaling={false} style={{ fontSize: 13 }}>{room.space.emoji ?? "#"}</Text> : <Symbol name={room.kind === "group" ? "person.2.fill" : "person.fill"} size={12} color={c.secondaryLabel} />}
        <Text numberOfLines={1} dynamicTypeRamp="footnote" style={{ flex: 1, fontSize: 13, fontWeight: unread ? "600" : "400", color: unread ? c.label : c.secondaryLabel }}>
          {where}
        </Text>
        <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>{formatChatTime(th.lastReply.createdAt)}</Text>
      </View>
      <View style={{ flexDirection: "row", gap: 10 }}>
        <ActorAvatar actor={th.root.author} size={32} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontWeight: "600", color: c.label }}>{th.root.author.displayName}</Text>
          <Text numberOfLines={2} dynamicTypeRamp="body" style={{ fontSize: 16, color: th.root.deleted ? c.secondaryLabel : c.label, fontStyle: th.root.deleted ? "italic" : "normal", fontWeight: unread ? "500" : "400" }}>
            {text}
          </Text>
          <Text numberOfLines={2} dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
            <Text style={{ fontWeight: "600" }}>{t`${replier}: `}</Text>
            {previewText(th.lastReply.excerpt) || t`Attachment`}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 2 }}>
            <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, fontWeight: "600", color: c.label }}>{replies}</Text>
            <Badge count={th.unreadCount} />
          </View>
        </View>
      </View>
    </Pressable>
  );
}

export const threadSeparator = (c: ReturnType<typeof useColors>) => ({ marginLeft: 58, height: StyleSheet.hairlineWidth, backgroundColor: c.separator });
