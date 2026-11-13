import { formatChatTime } from "@terminus/client";
import { Link, router } from "expo-router";
import { FlatList, Pressable, Text, View } from "react-native";
import { CONVERSATION_FILTERS, conversationName, useConversationActions, useConversations, type ConversationFilter } from "@/lib/chat-screens";
import { useColors } from "@/lib/colors";
import { Symbol } from "@/components/symbol";
import { AgentBadge, Button, Chip, ChipRow, EmptyState, ListState } from "@/components/ui";
import { Fab } from "@/components/fab";
import { MoreMenu } from "@/components/more-menu";

const android = process.env.EXPO_OS === "android";

/** Conversations: chat spaces, DMs and group DMs, with unread counts. Live over the event stream, polled when it is down. */
export default function Messages() {
  const c = useColors();
  const { me, filter, setFilter, list } = useConversations();
  const actions = useConversationActions();
  return (
    <View className="flex-1">
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1 bg-background"
        contentContainerClassName={android ? "pb-24" : undefined}
        data={list.data?.items ?? []}
        keyExtractor={(c) => c.id}
        refreshing={list.isFetching && !list.isRefetching}
        onRefresh={() => list.refetch()}
        ListHeaderComponent={
          <View className="flex-row items-center gap-2 px-4 py-2">
            <View className="flex-1">
              <ChipRow>
                {(Object.keys(CONVERSATION_FILTERS) as ConversationFilter[]).map((f) => (
                  <Chip key={f} label={CONVERSATION_FILTERS[f]} selected={filter === f} onPress={() => setFilter(f)} />
                ))}
              </ChipRow>
            </View>
            {!android && <Button small variant="outline" icon="square.and.pencil" label="新消息" onPress={() => router.push("/messages/new")} />}
          </View>
        }
        ListEmptyComponent={<ListState query={list} empty={<EmptyState title={filter === "unread" ? "没有未读消息" : "还没有对话"} description="在成员页给大家发私信，或加入聊天空间。" />} />}
        renderItem={({ item: room }) => {
          const others = room.participants.filter((p) => p.id !== me.data?.id);
          const name = conversationName(room, me.data?.id);
          const agent = room.kind === "dm" && others[0]?.kind === "agent";
          return (
            <View className={`flex-row items-center px-2 ${android ? "" : "border-b border-border"}`}>
              <Link href={{ pathname: "/messages/[roomId]", params: { roomId: room.id } }} asChild>
                <Pressable accessibilityLabel={`${name}${room.kind !== "space" && room.muted ? "，已静音" : ""}${room.unreadCount ? `，${room.unreadCount} 条未读` : ""}`} className="min-h-16 flex-1 flex-row items-center gap-3 px-2 py-3">
                  <View className={`size-10 items-center justify-center bg-muted ${agent || room.space ? "rounded-xl" : "rounded-full"}`}>
                    {room.space && !room.space.emoji ? (
                      <Symbol name="number" size={18} color={c.secondaryLabel} />
                    ) : (
                      <Text className="font-semibold text-muted-foreground">{room.space ? room.space.emoji : name.slice(0, 1) || "?"}</Text>
                    )}
                  </View>
                  <View className="flex-1">
                    <View className="flex-row items-center gap-1.5">
                      <Text className="shrink font-medium text-foreground" numberOfLines={1}>
                        {name}
                      </Text>
                      {agent && <AgentBadge />}
                      {room.kind !== "space" && room.muted && <Symbol name="bell.slash.fill" size={14} color={c.secondaryLabel} />}
                      {room.lastMessage && <Text className="ml-auto text-xs text-muted-foreground">{formatChatTime(room.lastMessage.createdAt)}</Text>}
                    </View>
                    <Text className="text-sm text-muted-foreground" numberOfLines={1}>
                      {room.lastMessage?.excerpt ?? "还没有消息"}
                    </Text>
                  </View>
                  {room.unreadCount > 0 && (
                    <Text className={`min-w-6 rounded-full px-2 py-0.5 text-center text-xs font-medium ${room.kind !== "space" && room.muted ? "bg-muted-foreground text-background" : "bg-primary text-primary-foreground"}`}>{room.unreadCount > 99 ? "99+" : room.unreadCount}</Text>
                  )}
                </Pressable>
              </Link>
              {room.kind !== "space" && android && (
                // Android: the row's secondary action lives in its overflow menu.
                <MoreMenu label={`${name}的更多操作`} actions={[{ label: room.muted ? "取消静音" : "静音", onPress: () => actions.toggleMute(room) }]} />
              )}
              {room.kind !== "space" && !android && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={room.muted ? "取消静音" : "静音"}
                  accessibilityHint={name}
                  onPress={() => actions.toggleMute(room)}
                  className="size-11 items-center justify-center rounded-full active:bg-muted"
                >
                  <Symbol name={room.muted ? "bell.fill" : "bell.slash"} size={18} color={room.muted ? c.tint : c.secondaryLabel} />
                </Pressable>
              )}
              {android && <View className="absolute bottom-0 right-0 h-px bg-border" style={{ left: 68 }} />}
            </View>
          );
        }}
      />
      <Fab icon="square.and.pencil" label="新消息" onPress={() => router.push("/messages/new")} />
    </View>
  );
}
