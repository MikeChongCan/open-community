import { formatChatTime } from "@terminus/client";
import { Link, router, Stack } from "expo-router";
import { useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { ActorAvatar } from "@/components/actor";
import { PreviewLink } from "@/components/preview-link";
import { Segmented } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { SwipeRow, type SwipeRowAccessibility } from "@/components/swipe-row";
import { AgentBadge, EmptyState, ListState } from "@/components/ui";
import { CONVERSATION_FILTERS, conversationName, useConversationActions, useConversations, type ConversationFilter } from "@/lib/chat-screens";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import type { Conversation } from "@/lib/types";

const AVATAR = 52;
const TEXT_INSET = 16 + AVATAR + 12;

function RoomAvatar({ room, myId }: { room: Conversation; myId?: string }) {
  const c = useColors();
  const others = room.participants.filter((p) => p.id !== myId);
  if (room.kind === "dm" && others[0]) return <ActorAvatar actor={others[0]} size={AVATAR} showLevel={false} />;
  const tile = { width: AVATAR, height: AVATAR, alignItems: "center", justifyContent: "center", backgroundColor: c.secondarySystemFill } as const;
  if (room.space) {
    return (
      <View style={[tile, { borderRadius: 14, borderCurve: "continuous" }]}>
        {room.space.emoji ? <Text style={{ fontSize: 26 }}>{room.space.emoji}</Text> : <Symbol name="number" size={24} color={c.secondaryLabel} />}
      </View>
    );
  }
  return (
    <View style={[tile, { borderRadius: AVATAR / 2 }]}>
      <Symbol name="person.2.fill" size={24} color={c.secondaryLabel} />
    </View>
  );
}

function Row({ room, myId }: { room: Conversation; myId?: string }) {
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
    ? [{ label: "已读", icon: "envelope.open", color: c.systemBlue, onPress: () => actions.markRead.mutate({ roomId: room.id }) }] as const
    : lastMessageId
      ? [{ label: "未读", icon: "envelope.badge", color: c.systemIndigo, onPress: () => actions.markUnread.mutate({ roomId: room.id, messageId: lastMessageId }) }] as const
      : [];
  const trailing = [
    ...(room.kind === "group" ? [{ label: "退出", icon: "rectangle.portrait.and.arrow.right", color: c.systemRed, destructive: true, onPress: () => actions.confirmLeave(room.id) }] : []),
    ...(room.kind !== "space" ? [{ label: room.muted ? "取消静音" : "静音", icon: room.muted ? "bell" : "bell.slash", color: c.systemIndigo, onPress: () => actions.toggleMute(room) }] : []),
  ] as const;
  return (
    <SwipeRow leading={leading} trailing={trailing}>
      {(accessibility: SwipeRowAccessibility, shouldPreventPress) => (
        <PreviewLink href={{ pathname: "/messages/[roomId]", params: { roomId: room.id } }} onPress={(event) => {
          if (shouldPreventPress?.()) event.preventDefault();
        }} menu={<>
          <Link.MenuAction icon="envelope.open" hidden={!unread} onPress={() => { haptics.selection(); actions.markRead.mutate({ roomId: room.id }); }}>
            标为已读
          </Link.MenuAction>
          <Link.MenuAction icon={room.muted ? "bell" : "bell.slash"} hidden={room.kind === "space"} onPress={() => actions.toggleMute(room)}>
            {room.muted ? "取消静音" : "静音"}
          </Link.MenuAction>
          <Link.MenuAction icon="number" hidden={!room.space} onPress={() => room.space && router.push({ pathname: "/spaces/[spaceId]", params: { spaceId: room.space.id } })}>
            查看空间
          </Link.MenuAction>
          <Link.MenuAction icon="person.crop.circle" hidden={!other} onPress={() => other && router.push({ pathname: "/members/[actorId]", params: { actorId: other.id } })}>
            查看资料
          </Link.MenuAction>
          <Link.MenuAction icon="rectangle.portrait.and.arrow.right" destructive hidden={room.kind !== "group"} onPress={() => actions.confirmLeave(room.id)}>
            退出群聊
          </Link.MenuAction>
        </>}>
          <Pressable
            {...accessibility}
            accessibilityRole="link"
            accessibilityLabel={`${name}${muted ? "，已静音" : ""}${unread ? `，${room.unreadCount} 条未读` : ""}，${room.lastMessage?.excerpt ?? "还没有消息"}，${time}`}
          >
            {/* Static styles only: Link asChild (Slot) drops a function style, so the row layout lives on an inner View. */}
            {({ pressed }) => (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 16, paddingRight: 16, paddingVertical: 10, backgroundColor: pressed ? c.systemFill : c.systemBackground }}>
                <RoomAvatar room={room} myId={myId} />
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Text numberOfLines={1} dynamicTypeRamp="headline" style={{ flexShrink: 1, fontSize: 17, fontWeight: "600", color: c.label }}>
                      {name}
                    </Text>
                    {other?.kind === "agent" && <AgentBadge />}
                    {muted && <Symbol name="bell.slash.fill" size={14} color={c.secondaryLabel} />}
                    <View style={{ flex: 1 }} />
                    {room.pinned && <Symbol name="pin.fill" size={12} color={c.tertiaryLabel} />}
                    {!!time && (
                      <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: unread && !muted ? c.tint : c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
                        {time}
                      </Text>
                    )}
                    <Symbol name="chevron.right" size={12} weight="semibold" color={c.tertiaryLabel} />
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                    <Text numberOfLines={2} dynamicTypeRamp="subheadline" style={{ flex: 1, fontSize: 15, lineHeight: 20, color: c.secondaryLabel }}>
                      {room.lastMessage?.excerpt ?? "还没有消息"}
                    </Text>
                    {unread && (
                      <View style={{ minWidth: 22, height: 22, paddingHorizontal: 7, marginTop: 1, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: muted ? c.systemGray : c.tint }}>
                        <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, fontWeight: "600", color: "#FFFFFF", fontVariant: ["tabular-nums"] }}>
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

/** 消息 on iOS: Messages-style rows, a segmented filter, 新消息 in the navigation bar, long-press actions. */
export default function Messages() {
  const c = useColors();
  const { me, filter, setFilter, list } = useConversations();
  const [q, setQ] = useState("");
  const term = q.trim().toLowerCase();
  const rooms = (list.data?.items ?? []).filter((room) => !term || `${conversationName(room, me.data?.id)} ${room.lastMessage?.excerpt ?? ""}`.toLowerCase().includes(term));
  return (
    <>
      <Stack.SearchBar placement="stacked" hideWhenScrolling={false} placeholder="搜索对话" cancelButtonText="取消" autoCapitalize="none" onChangeText={(e) => setQ(e.nativeEvent.text)} onCancelButtonPress={() => setQ("")} />
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        style={{ flex: 1, backgroundColor: c.systemBackground }}
        contentContainerStyle={{ paddingBottom: 24 }}
        data={rooms}
        keyExtractor={(room) => room.id}
        refreshing={list.isFetching && !list.isRefetching}
        onRefresh={() => list.refetch()}
        ListHeaderComponent={
          <Segmented
            label="筛选"
            style={{ marginHorizontal: 16, marginTop: 4, marginBottom: 8 }}
            options={Object.entries(CONVERSATION_FILTERS) as [ConversationFilter, string][]}
            value={filter}
            onChange={setFilter}
          />
        }
        ItemSeparatorComponent={() => <View style={{ marginLeft: TEXT_INSET, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />}
        ListEmptyComponent={
          <ListState
            query={list}
            empty={
              term ? (
                <EmptyState icon="magnifyingglass" title="没有找到对话" description="试试对方的名字，或消息里的字。" />
              ) : (
                <EmptyState icon="bubble.left.and.bubble.right" title={filter === "unread" ? "没有未读消息" : "还没有对话"} description="在成员页给大家发私信，或加入聊天空间。" />
              )
            }
          />
        }
        renderItem={({ item: room }) => <Row room={room} myId={me.data?.id} />}
      />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button icon="square.and.pencil" accessibilityLabel="新消息" tintColor={c.tint} onPress={() => { haptics.selection(); router.push("/messages/new"); }} />
      </Stack.Toolbar>
    </>
  );
}
