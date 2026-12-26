import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { formatChatTime, previewText } from "@terminus/client";
import { Link, router, Stack } from "expo-router";
import { useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { RoomAvatar } from "@/components/room-avatar";
import { TabToolbar } from "@/components/tab-toolbar";
import { PreviewLink } from "@/components/preview-link";
import { FilterPills, useScrollBottomInset } from "@/components/community-hub";
import { Symbol } from "@/components/symbol";
import { SwipeRow, type SwipeRowAccessibility } from "@/components/swipe-row";
import { AgentBadge, EmptyState, ListState } from "@/components/ui";
import { ThreadsEntry, useUnreadThreads } from "@/components/chat-threads";
import { CONVERSATION_FILTERS, conversationName, useConversationActions, useConversations, type ConversationFilter } from "@/lib/chat-screens";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { usePullRefresh } from "@/lib/pull-refresh";
import type { Conversation } from "@/lib/types";
import { RADIUS } from "@/lib/style";

const AVATAR = 52;
const TEXT_INSET = 16 + AVATAR + 12;

function Row({ room, myId }: { room: Conversation; myId?: string }) {
  const { t } = useLingui();
  const c = useColors();
  const actions = useConversationActions();
  const others = room.participants.filter((p) => p.id !== myId);
  const name = conversationName(room, myId);
  const other = room.kind === "dm" ? others[0] : undefined;
  const unread = room.unreadCount > 0;
  // Muted, as in iOS Messages: the time and the unread count are grey, not the tint.
  const muted = room.kind !== "space" && room.muted;
  const time = room.lastMessage ? formatChatTime(room.lastMessage.createdAt) : "";
  const lastMessageId = room.lastMessage?.id;
  const leading = unread
    ? [{ label: t({ message: "Read", context: "mark as read swipe action" }), icon: "envelope.open", color: c.systemBlue, onPress: () => actions.markRead.mutate({ roomId: room.id }) }] as const
    : lastMessageId
      ? [{ label: t({ message: "Unread", context: "mark as unread swipe action" }), icon: "envelope.badge", color: c.systemIndigo, onPress: () => actions.markUnread.mutate({ roomId: room.id, messageId: lastMessageId }) }] as const
      : [];
  const trailing = [
    ...(room.kind === "group" ? [{ label: t({ message: "Leave", context: "leave group swipe action" }), icon: "rectangle.portrait.and.arrow.right", color: c.systemRed, destructive: true, onPress: () => actions.confirmLeave(room.id) }] : []),
    ...(room.kind !== "space" ? [{ label: room.muted ? t`Unmute` : t`Mute`, icon: room.muted ? "bell" : "bell.slash", color: c.systemIndigo, onPress: () => actions.toggleMute(room) }] : []),
  ] as const;
  // A picture or a video is not words: its stored marker never shows in a preview.
  const large = useWindowDimensions().fontScale >= 1.6;
  const when = !!time && (
    <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: unread && !muted ? c.tint : c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
      {time}
    </Text>
  );
  const excerpt = room.lastMessage ? previewText(room.lastMessage.excerpt) || t`Attachment` : t`No messages yet`;
  const label = [name, muted ? t`Muted` : null, unread ? plural(room.unreadCount, { one: "# unread", other: "# unread" }) : null, excerpt, time]
    .filter(Boolean)
    .join(", ");
  return (
    <SwipeRow leading={leading} trailing={trailing}>
      {(accessibility: SwipeRowAccessibility, shouldPreventPress) => (
        <PreviewLink href={{ pathname: "/messages/[roomId]", params: { roomId: room.id } }} onPress={(event) => {
          if (shouldPreventPress?.()) event.preventDefault();
        }} menu={<>
          <Link.MenuAction icon="envelope.open" hidden={!unread} onPress={() => { haptics.selection(); actions.markRead.mutate({ roomId: room.id }); }}>
            {t`Mark as read`}
          </Link.MenuAction>
          <Link.MenuAction icon={room.muted ? "bell" : "bell.slash"} hidden={room.kind === "space"} onPress={() => actions.toggleMute(room)}>
            {room.muted ? t`Unmute` : t`Mute`}
          </Link.MenuAction>
          <Link.MenuAction icon="number" hidden={!room.space} onPress={() => room.space && router.push({ pathname: "/spaces/[spaceId]", params: { spaceId: room.space.id } })}>
            {t`View space`}
          </Link.MenuAction>
          <Link.MenuAction icon="person.crop.circle" hidden={!other} onPress={() => other && router.push({ pathname: "/members/[actorId]", params: { actorId: other.id } })}>
            {t`View profile`}
          </Link.MenuAction>
          <Link.MenuAction icon="rectangle.portrait.and.arrow.right" destructive hidden={room.kind !== "group"} onPress={() => actions.confirmLeave(room.id)}>
            {t`Leave group`}
          </Link.MenuAction>
        </>}>
          <Pressable
            {...accessibility}
            accessibilityRole="link"
            accessibilityLabel={label}
          >
            {/* Static styles only: Link asChild (Slot) drops a function style, so the row layout lives on an inner View. */}
            {({ pressed }) => (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 16, paddingRight: 16, paddingVertical: 10, backgroundColor: pressed ? c.systemFill : c.systemBackground }}>
                <RoomAvatar room={room} myId={myId} size={AVATAR} />
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Text numberOfLines={large ? 2 : 1} dynamicTypeRamp="headline" style={{ flexShrink: 1, fontSize: 17, fontWeight: "600", color: c.label }}>
                      {name}
                    </Text>
                    {other?.kind === "agent" && <AgentBadge />}
                    {muted && <Symbol name="bell.slash.fill" size={14} color={c.secondaryLabel} />}
                    <View style={{ flex: 1 }} />
                    {room.pinned && <Symbol name="pin.fill" size={12} color={c.tertiaryLabel} />}
                    {!large && when}
                  </View>
                  {/* At large text the time would leave the name two letters. */}
                  {large && when}
                  <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                    <Text numberOfLines={2} dynamicTypeRamp="subheadline" style={{ flex: 1, fontSize: 15, lineHeight: 20, color: c.secondaryLabel }}>
                      {excerpt}
                    </Text>
                    {unread && (
                      <View style={{ minWidth: 22, minHeight: 22, paddingHorizontal: 7, marginTop: 1, borderRadius: RADIUS.full, alignItems: "center", justifyContent: "center", backgroundColor: muted ? c.systemGray : c.tint }}>
                        <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, fontWeight: "600", color: muted ? "#FFFFFF" : c.onPrimary, fontVariant: ["tabular-nums"] }}>
                          {room.unreadCount > 99 ? "99+" : room.unreadCount}
                        </Text>
                      </View>
                    )}
                  </View>
                </View>
              </View>
            )}
          </Pressable>
        </PreviewLink>
      )}
    </SwipeRow>
  );
}

/** Messages on iOS: Messages-style rows, a segmented filter, "New message" in the navigation bar, long-press actions. */
export default function Messages() {
  const { t } = useLingui();
  const c = useColors();
  const bottomInset = useScrollBottomInset({ tabBar: true });
  const { me, filter, setFilter, list } = useConversations();
  const [q, setQ] = useState("");
  const term = q.trim().toLowerCase();
  const { refreshing, onRefresh } = usePullRefresh(list.refetch);
  const unreadThreads = useUnreadThreads();
  const compose = () => router.push("/messages/new");
  const rooms = (list.data?.items ?? []).filter((room) => !term || `${conversationName(room, me.data?.id)} ${previewText(room.lastMessage?.excerpt ?? "")}`.toLowerCase().includes(term));
  return (
    <>
      <Stack.SearchBar placement="stacked" hideWhenScrolling={false} placeholder={t`Search conversations`} cancelButtonText={t`Cancel`} autoCapitalize="none" onChangeText={(e) => setQ(e.nativeEvent.text)} onCancelButtonPress={() => setQ("")} />
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        style={{ flex: 1, backgroundColor: c.systemBackground }}
        contentContainerStyle={{ paddingBottom: bottomInset }}
        data={rooms}
        keyExtractor={(room) => room.id}
        refreshing={refreshing}
        onRefresh={onRefresh}
        ListHeaderComponent={
          <>
            <FilterPills
              options={Object.entries(CONVERSATION_FILTERS) as [ConversationFilter, string][]}
              value={filter}
              onChange={setFilter}
              bottomSpacing={8}
            />
            {/* A row only when a thread waits for you; otherwise Threads is in the menu. */}
            {!term && unreadThreads > 0 && <ThreadsEntry />}
          </>
        }
        ItemSeparatorComponent={() => <View style={{ marginLeft: TEXT_INSET, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />}
        ListEmptyComponent={
          <ListState
            query={list}
            empty={
              term ? (
                <EmptyState icon="magnifyingglass" title={t`No conversations found`} description={t`Try the person's name, or words from a message.`} />
              ) : (
                <EmptyState
                  icon="bubble.left.and.bubble.right"
                  title={filter === "unread" ? t`No unread messages` : t`No conversations yet`}
                  description={t`Send someone a direct message from their member page, or join a chat space.`}
                  action={{ label: t`New message`, onPress: compose }}
                />
              )
            }
          />
        }
        renderItem={({ item: room }) => <Row room={room} myId={me.data?.id} />}
      />
      <TabToolbar actions={[{ icon: "square.and.pencil", label: t`New message`, onPress: compose }]} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel={t`More`} tintColor={c.label}>
          <Stack.Toolbar.MenuAction icon="bubble.left.and.bubble.right" onPress={() => router.push("/messages/threads")}>
            {t`Threads`}
          </Stack.Toolbar.MenuAction>
        </Stack.Toolbar.Menu>
      </Stack.Toolbar>
    </>
  );
}
