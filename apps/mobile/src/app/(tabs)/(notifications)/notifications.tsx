import { formatRelative, NOTIFICATION_FILTER_CHIPS, NOTIFICATION_TAB_LABELS, notificationLabel } from "@terminus/client";
import { router } from "expo-router";
import { FlatList, Pressable, ScrollView, Text, View } from "react-native";
import { useNotificationCenter } from "@/lib/notification-center";
import { NotificationAvatar, previewLines } from "@/components/notification-avatar";
import { Button, Chip, EmptyState, ListState } from "@/components/ui";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";
import { confirmAction } from "@/lib/confirm";
import { ListFooter } from "@/components/list-footer";
import { MoreMenu } from "@/components/more-menu";

const android = process.env.EXPO_OS === "android";

/** 通知 Tab: the notification center's tabs (审核 only for staff); a row opens what it is about and marks it read. */
export default function Notifications() {
  const c = useColors();
  const { tab, setTab, filter, setFilter, tabs, counts, list, paging, markRead, remove, deleteRead, open, unread } = useNotificationCenter();
  const confirmDeleteRead = () => confirmAction("删除所有已读通知？", "删除后无法恢复。", "删除", () => deleteRead.mutate({}));
  return (
    <FlatList
      key={`${tab}-${filter}`}
      contentInsetAdjustmentBehavior="automatic"
      className="flex-1 bg-background"
      data={list.data?.items ?? []}
      keyExtractor={(n) => n.id}
      onEndReached={paging.onEndReached}
      onEndReachedThreshold={paging.onEndReachedThreshold}
      refreshing={paging.refreshing}
      onRefresh={() => (paging.onRefresh(), counts.refetch())}
      ListFooterComponent={<ListFooter loading={paging.loadingMore} failed={paging.loadMoreFailed} onRetry={paging.retryLoadMore} />}
      ListHeaderComponent={
        <View>
          <View className="flex-row items-center border-b border-border">
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName={android ? "pl-1 pr-3" : "gap-1 px-3 py-2"}>
              {tabs.map((t) => (
                android ? (
                  // Material 3 scrollable tabs: Title Small labels, a 3dp primary indicator under the selected one.
                  <Pressable
                    key={t}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: filter === "all" && tab === t }}
                    onPress={() => setTab(t)}
                    android_ripple={{ color: `${c.tint as string}1F` }}
                    className="h-12 justify-center px-3"
                  >
                    <View className="flex-row items-center gap-1">
                      <Text style={{ fontSize: 14, fontWeight: "500", color: filter === "all" && tab === t ? c.tint : c.secondaryLabel }}>{NOTIFICATION_TAB_LABELS[t]}</Text>
                      {!!counts.data?.[t] && <Text style={{ fontSize: 12, color: c.secondaryLabel }}>{counts.data[t]}</Text>}
                    </View>
                    {filter === "all" && tab === t && <View className="absolute inset-x-3 bottom-0 h-[3px] rounded-t-[3px]" style={{ backgroundColor: c.tint }} />}
                  </Pressable>
                ) : (
                  <Pressable
                    key={t}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: filter === "all" && tab === t }}
                    onPress={() => setTab(t)}
                    className={`min-h-11 flex-row items-center rounded-lg px-3 ${filter === "all" && tab === t ? "bg-muted" : ""}`}
                  >
                    <Text className={filter === "all" && tab === t ? "font-medium text-foreground" : "text-muted-foreground"}>{NOTIFICATION_TAB_LABELS[t]}</Text>
                    {!!counts.data?.[t] && <Text className="ml-1 text-xs text-muted-foreground">{counts.data[t]}</Text>}
                  </Pressable>
                )
              ))}
            </ScrollView>
            {android ? (
              <Pressable accessibilityRole="link" accessibilityLabel="通知设置" onPress={() => router.push("/settings/notifications")} android_ripple={{ color: `${c.label as string}1F`, borderless: true, radius: 20 }} className="size-12 items-center justify-center">
                <Symbol name="gearshape" size={24} color={c.secondaryLabel} />
              </Pressable>
            ) : (
              <Pressable accessibilityRole="link" onPress={() => router.push("/settings/notifications")} className="min-h-11 justify-center px-4">
                <Text className="text-sm text-muted-foreground">设置</Text>
              </Pressable>
            )}
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-2 px-4 py-2">
            {NOTIFICATION_FILTER_CHIPS.map(({ key, label }) => {
              const count = counts.data?.filters[key] ?? 0;
              return <Chip key={key} label={count ? `${label} ${count > 99 ? "99+" : count}` : label} selected={filter === key} onPress={() => setFilter(key)} />;
            })}
          </ScrollView>
          <View className="flex-row justify-end gap-2 px-2 py-1">
            {unread && <Button small variant="ghost" label="全部标为已读" disabled={markRead.isPending} onPress={() => markRead.mutate({ tab, filter })} />}
            <Button small variant="ghost" icon="trash" label="删除已读" disabled={deleteRead.isPending} onPress={confirmDeleteRead} />
          </View>
        </View>
      }
      ListEmptyComponent={<ListState query={list} empty={<EmptyState title="暂时没有通知" description="有人回复、@ 你或审批有结果时会出现在这里。" />} />}
      renderItem={({ item: n }) => {
        const { title, excerpt } = previewLines(n);
        return (
          <View className={`flex-row items-center border-b border-border pr-2 ${android && !n.readAt ? "bg-accent/40" : ""}`}>
            <Pressable
              accessibilityRole="link"
              onPress={() => open(n)}
              android_ripple={{ color: `${c.tint as string}22` }}
              className={`flex-1 flex-row items-start ${android ? "min-h-[72px] gap-4 py-3 pl-4" : "min-h-16 gap-3 p-4"} ${n.readAt || android ? "" : "bg-accent/40"}`}
            >
              <NotificationAvatar actor={n.actor} size={40} type={android ? n.type : undefined} />
              <View className="flex-1 gap-0.5">
                <Text className="text-body text-foreground">
                  <Text className="font-medium text-foreground">{n.actor?.displayName ?? "有人"}</Text> {notificationLabel(n.type, n.data)}
                </Text>
                {title && <Text numberOfLines={1} className="text-sm font-medium text-foreground">{title}</Text>}
                {excerpt && <Text numberOfLines={2} className="text-sm text-muted-foreground">{excerpt}</Text>}
                <Text className="text-meta text-muted-foreground">{formatRelative(n.createdAt)}</Text>
              </View>
              {!n.readAt && <View accessibilityLabel="未读" className="mt-2 size-2 rounded-full bg-primary" />}
            </Pressable>
            {android ? (
              // Material lists keep secondary actions in the row's overflow menu, not a red icon on every row.
              <MoreMenu label={`${n.actor ? `来自 ${n.actor.displayName} 的` : ""}通知的更多操作`} actions={[{ label: "删除通知", danger: true, onPress: () => remove.mutate({ id: n.id }) }]} />
            ) : (
              <Pressable accessibilityRole="button" accessibilityLabel={`删除${n.actor ? `来自 ${n.actor.displayName} 的` : ""}通知`} onPress={() => remove.mutate({ id: n.id })} className="size-11 items-center justify-center rounded-full active:bg-muted">
                <Symbol name="trash" size={18} color={c.systemRed} />
              </Pressable>
            )}
          </View>
        );
      }}
    />
  );
}
