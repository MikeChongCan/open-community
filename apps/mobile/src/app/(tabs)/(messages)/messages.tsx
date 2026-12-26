import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { formatChatTime, previewText } from "@terminus/client";
import { Link, router } from "expo-router";
import { FlatList, Pressable, Text, View } from "react-native";
import { CONVERSATION_FILTERS, conversationName, useConversationActions, useConversations, type ConversationFilter } from "@/lib/chat-screens";
import { useColors } from "@/lib/colors";
import { Symbol } from "@/components/symbol";
import { AgentBadge, Button, Chip, ChipRow, EmptyState, ListState } from "@/components/ui";
import { Fab } from "@/components/fab";
import { MoreMenu } from "@/components/more-menu";
import { ThreadsEntry, useUnreadThreads } from "@/components/chat-threads";
import { RoomAvatar } from "@/components/room-avatar";
import { usePullRefresh } from "@/lib/pull-refresh";
import { useScrollBottomInset } from "@/components/community-hub";
import { RIPPLE } from "@/lib/style";

const android = process.env.EXPO_OS === "android";

/** Conversations: chat spaces, DMs and group DMs, with unread counts. Live over the event stream, polled when it is down. */
export default function Messages() {
  const { t } = useLingui();
  const c = useColors();
  const bottomInset = useScrollBottomInset({ tabBar: true, fab: android });
  const { me, filter, setFilter, list } = useConversations();
  const actions = useConversationActions();
  const { refreshing, onRefresh } = usePullRefresh(list.refetch);
  const unreadThreads = useUnreadThreads();
  const compose = () => router.push("/messages/new");
  return (
    <View className="flex-1">
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1 bg-background"
        contentContainerStyle={{ paddingBottom: bottomInset }}
        data={list.data?.items ?? []}
        keyExtractor={(c) => c.id}
        refreshing={refreshing}
        onRefresh={onRefresh}
        ListHeaderComponent={
          <View>
            <View className="flex-row items-center gap-2 px-4 py-2">
              <View className="flex-1">
                <ChipRow>
                  {(Object.keys(CONVERSATION_FILTERS) as ConversationFilter[]).map((f) => (
                    <Chip key={f} label={CONVERSATION_FILTERS[f]} selected={filter === f} onPress={() => setFilter(f)} />
                  ))}
                </ChipRow>
              </View>
              {!android && <Button small variant="outline" icon="square.and.pencil" label={t`New message`} onPress={compose} />}
              <MoreMenu label={t`More`} actions={[{ label: t`Threads`, icon: "bubble.left.and.bubble.right", onPress: () => router.push("/messages/threads") }]} />
            </View>
            {unreadThreads > 0 && <ThreadsEntry />}
          </View>
        }
        ListEmptyComponent={
          <ListState
            query={list}
            empty={<EmptyState title={filter === "unread" ? t`No unread messages` : t`No conversations yet`} description={t`Send someone a direct message from their member page, or join a chat space.`} action={{ label: t`New message`, onPress: compose }} />}
          />
        }
        renderItem={({ item: room }) => {
          const others = room.participants.filter((p) => p.id !== me.data?.id);
          const name = conversationName(room, me.data?.id);
          const agent = room.kind === "dm" && others[0]?.kind === "agent";
          const label = [
            name,
            room.kind !== "space" && room.muted ? t`Muted` : null,
            room.unreadCount ? plural(room.unreadCount, { one: "# unread", other: "# unread" }) : null,
          ]
            .filter(Boolean)
            .join(", ");
          return (
            <View className={`flex-row items-center px-2 ${android ? "" : "border-b border-border"}`}>
              <Link href={{ pathname: "/messages/[roomId]", params: { roomId: room.id } }} asChild>
                <Pressable android_ripple={RIPPLE} accessibilityLabel={label} className="min-h-16 flex-1 flex-row items-center gap-3 px-2 py-3">
                  <RoomAvatar room={room} myId={me.data?.id} size={48} />
                  <View className="flex-1">
                    <View className="flex-row items-center gap-1.5">
                      <Text className="shrink font-medium text-foreground" numberOfLines={1}>
                        {name}
                      </Text>
                      {agent && <AgentBadge />}
                      {room.kind !== "space" && room.muted && <Symbol name="bell.slash.fill" size={14} color={c.secondaryLabel} />}
                      {room.lastMessage && <Text className="ml-auto shrink-0 text-xs text-muted-foreground">{formatChatTime(room.lastMessage.createdAt)}</Text>}
                    </View>
                    <Text className="text-sm text-muted-foreground" numberOfLines={1}>
                      {room.lastMessage ? previewText(room.lastMessage.excerpt) || t`Attachment` : t`No messages yet`}
                    </Text>
                  </View>
                  {room.unreadCount > 0 && (
                    <Text className={`min-w-6 rounded-full px-2 py-0.5 text-center text-xs font-medium ${room.kind !== "space" && room.muted ? "bg-muted-foreground text-background" : "bg-primary text-primary-foreground"}`}>{room.unreadCount > 99 ? "99+" : room.unreadCount}</Text>
                  )}
                </Pressable>
              </Link>
              {room.kind !== "space" && android && (
                // Android: the row's secondary action lives in its overflow menu.
                <MoreMenu label={t`More actions for ${name}`} actions={[{ label: room.muted ? t`Unmute` : t`Mute`, onPress: () => actions.toggleMute(room) }]} />
              )}
              {room.kind !== "space" && !android && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={room.muted ? t`Unmute` : t`Mute`}
                  accessibilityHint={name}
                  onPress={() => actions.toggleMute(room)}
                  className="size-11 items-center justify-center rounded-full active:bg-muted"
                >
                  <Symbol name={room.muted ? "bell.fill" : "bell.slash"} size={18} color={room.muted ? c.tint : c.secondaryLabel} />
                </Pressable>
              )}
              {android && <View className="absolute bottom-0 right-0 h-px bg-border" style={{ left: 76 }} />}
            </View>
          );
        }}
      />
      <Fab inTabs icon="square.and.pencil" label={t`New message`} onPress={compose} />
    </View>
  );
}
