import { useLingui } from "@lingui/react/macro";
import { formatRelative, notificationDetail, notificationLabel } from "@terminus/client";
import { router, Stack } from "expo-router";
import { FlatList, Pressable, ScrollView, Text, View } from "react-native";
import { useNotificationCenter } from "@/lib/notification-center";
import { NotificationAvatar, previewLines } from "@/components/notification-avatar";
import { Chip, EmptyState, ListState } from "@/components/ui";
import { HeaderActions } from "@/components/tab-stack";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";
import { confirmAction } from "@/lib/confirm";
import { ListFooter } from "@/components/list-footer";
import { MoreMenu } from "@/components/more-menu";
import { useScrollBottomInset } from "@/components/community-hub";

const android = process.env.EXPO_OS === "android";

/** Notifications tab: the notification center's tabs (Moderation only for staff); a row opens what it is about and marks it read. */
export default function Notifications() {
  const { t } = useLingui();
  const c = useColors();
  const bottomInset = useScrollBottomInset({ tabBar: true });
  const { view, setView, views, counts, list, paging, markAllRead, markRead, remove, deleteRead, open, unread } = useNotificationCenter();
  const confirmDeleteRead = () => confirmAction(t`Delete all read notifications?`, t`This can't be undone.`, t`Delete`, () => deleteRead.mutate({}));
  return (
    <>
    <Stack.Screen
      options={{
        headerRight: () => (
          <HeaderActions>
            {unread && (
              <Pressable accessibilityRole="button" accessibilityLabel={t`Mark all as read`} disabled={markRead.isPending} onPress={markAllRead} android_ripple={{ color: `${c.label as string}1F`, borderless: true, radius: 20 }} className="size-12 items-center justify-center">
                <Symbol name="checkmark.circle" size={24} color={c.label} />
              </Pressable>
            )}
            <MoreMenu
              label={t`More`}
              actions={[
                { label: t`Delete read`, danger: true, onPress: confirmDeleteRead },
                { label: t`Notification settings`, onPress: () => router.push("/settings/notifications") },
              ]}
            />
          </HeaderActions>
        ),
      }}
    />
    <FlatList
      key={view}
      contentInsetAdjustmentBehavior="automatic"
      className="flex-1 bg-background"
      contentContainerStyle={{ paddingBottom: bottomInset }}
      data={list.data?.items ?? []}
      keyExtractor={(n) => n.id}
      onEndReached={paging.onEndReached}
      onEndReachedThreshold={paging.onEndReachedThreshold}
      refreshing={paging.refreshing}
      onRefresh={() => (paging.onRefresh(), counts.refetch())}
      ListFooterComponent={<ListFooter loading={paging.loadingMore} failed={paging.loadMoreFailed} onRetry={paging.retryLoadMore} />}
      ListHeaderComponent={
        // One row of choices; the actions are in the bar.
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-2 px-4 py-2">
          {views.map(([key, label]) => (
            <Chip key={key} label={label} selected={view === key} onPress={() => setView(key)} />
          ))}
        </ScrollView>
      }
      ListEmptyComponent={<ListState query={list} empty={<EmptyState title={t`No notifications yet`} description={t`Replies, @mentions and approval results will show up here.`} />} />}
      renderItem={({ item: n }) => {
        const { title, excerpt } = previewLines(n);
        const detail = !title && !excerpt ? notificationDetail(n.data) : null;
        const from = n.actor?.displayName;
        return (
          <View className="flex-row items-center border-b border-border pr-2">
            <Pressable
              accessibilityRole="link"
              onPress={() => open(n)}
              android_ripple={{ color: `${c.tint as string}22` }}
              className={`flex-1 flex-row items-start ${android ? "min-h-[72px] gap-4 py-3 pl-4" : "min-h-16 gap-3 p-4"}`}
            >
              <NotificationAvatar actor={n.actor} size={40} type={android ? n.type : undefined} />
              <View className="flex-1 gap-0.5">
                <Text className="text-body text-foreground">
                  <Text className="font-medium text-foreground">{from ?? t`Someone`}</Text> {notificationLabel(n.type, n.data)}
                </Text>
                {title && <Text numberOfLines={1} className="text-sm font-medium text-foreground">{title}</Text>}
                {(excerpt || detail) && <Text numberOfLines={2} className="text-sm text-muted-foreground">{excerpt ?? detail}</Text>}
                <Text className="text-meta text-muted-foreground">{formatRelative(n.createdAt)}</Text>
              </View>
              {!n.readAt && <View accessibilityLabel={t`Unread`} className="mt-2 size-2 rounded-full bg-primary" />}
            </Pressable>
            {android ? (
              // Material lists keep secondary actions in the row's overflow menu, not a red icon on every row.
              <MoreMenu
                label={from ? t`More actions for the notification from ${from}` : t`More actions for this notification`}
                actions={[{ label: t`Delete notification`, danger: true, onPress: () => remove.mutate({ id: n.id }) }]}
              />
            ) : (
              <Pressable accessibilityRole="button" accessibilityLabel={from ? t`Delete the notification from ${from}` : t`Delete notification`} onPress={() => remove.mutate({ id: n.id })} className="size-11 items-center justify-center rounded-full active:bg-muted">
                <Symbol name="trash" size={18} color={c.systemRed} />
              </Pressable>
            )}
          </View>
        );
      }}
    />
    </>
  );
}
