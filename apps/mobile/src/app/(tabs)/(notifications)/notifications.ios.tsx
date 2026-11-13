import { formatRelative, NOTIFICATION_FILTER_CHIPS, NOTIFICATION_TAB_LABELS, notificationLabel } from "@terminus/client";
import type { ReactNode } from "react";
import { Link, router, Stack } from "expo-router";
import { FlatList, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { NotificationAvatar, previewLines, typeBadgeIcon } from "@/components/notification-avatar";
import { PreviewLink } from "@/components/preview-link";
import { EmptyState, ListState } from "@/components/ui";
import { Symbol } from "@/components/symbol";
import { SwipeRow, type SwipeRowAccessibility } from "@/components/swipe-row";
import { useColors } from "@/lib/colors";
import { confirmAction } from "@/lib/confirm";
import { haptics } from "@/lib/haptics";
import { notificationHref } from "@/lib/links";
import { useNotificationCenter } from "@/lib/notification-center";
import type { Notification } from "@/lib/types";
import { ListFooter } from "@/components/list-footer";

const AVATAR = 40;
/** Leading gutter for the unread dot, then the avatar; the hairline starts where the text does. */
const GUTTER = 22;
const TEXT_INSET = GUTTER + AVATAR + 12;

/** The chips scroll under the full width, with the list's 16pt inset before the first one. */
function ChipRowPadded({ children }: { children: ReactNode }) {
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }} style={{ flexGrow: 0 }}>{children}</ScrollView>;
}

/** A filter pill: the tint when selected, a red count badge on the unread ones (as on the Mail and Messages filters). */
function FilterChip({ label, count, selected, onPress }: { label: string; count: number; selected: boolean; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={count ? `${label}，${count} 条未读` : label}
      accessibilityState={{ selected }}
      onPress={onPress}
      hitSlop={{ top: 5, bottom: 5 }}
      style={({ pressed }) => ({ height: 34, flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 14, paddingRight: count ? 8 : 14, borderRadius: 17, borderCurve: "continuous", backgroundColor: selected ? c.tint : c.tertiarySystemFill, opacity: pressed ? 0.7 : 1 })}
    >
      <Text numberOfLines={1} dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontWeight: selected ? "600" : "500", color: selected ? "#FFFFFF" : c.label }}>
        {label}
      </Text>
      {count > 0 && (
        <View style={{ minWidth: 20, height: 20, paddingHorizontal: 6, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: selected ? "#FFFFFF" : c.systemRed }}>
          <Text style={{ fontSize: 12, fontWeight: "600", color: selected ? c.tint : "#FFFFFF", fontVariant: ["tabular-nums"] }}>{count > 99 ? "99+" : count}</Text>
        </View>
      )}
    </Pressable>
  );
}

/** The type of a notification (@, heart, reply) as a small colored disc on the avatar's corner. */
function TypeBadge({ type }: { type: string }) {
  const c = useColors();
  const icon = typeBadgeIcon(type);
  if (!icon) return null;
  const color = icon === "at" ? c.systemBlue : icon === "heart.fill" ? c.systemRed : c.systemGreen;
  return (
    <View pointerEvents="none" style={{ position: "absolute", right: -4, bottom: -4, width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: color, borderWidth: 2, borderColor: c.systemBackground }}>
      <Symbol name={icon} size={10} weight="bold" color="#FFFFFF" />
    </View>
  );
}

function Row({ n, onOpen, onMarkRead, onDelete }: { n: Notification; onOpen: () => void; onMarkRead: () => void; onDelete: () => void }) {
  const c = useColors();
  const unread = !n.readAt;
  const href = notificationHref(n);
  const name = n.actor?.displayName ?? "有人";
  const label = notificationLabel(n.type, n.data);
  const { title, excerpt } = previewLines(n);
  const row = (accessibility: SwipeRowAccessibility, onPress?: () => void) => (
    <Pressable
      {...accessibility}
      accessibilityRole="link"
      accessibilityLabel={`${unread ? "未读，" : ""}${name} ${label}，${formatRelative(n.createdAt)}`}
      onPress={onPress}
    >
      {/* Static styles only: Link asChild (Slot) drops a function style, so the row layout lives on an inner View. */}
      {({ pressed }) => (
        <View style={{ flexDirection: "row", alignItems: "flex-start", paddingRight: 16, paddingVertical: 12, backgroundColor: pressed ? c.systemFill : c.systemBackground }}>
          <View style={{ width: GUTTER, height: AVATAR, alignItems: "center", justifyContent: "center" }}>
            {unread && <View style={{ width: 9, height: 9, borderRadius: 4.5, backgroundColor: c.tint }} />}
          </View>
          <View style={{ width: AVATAR, height: AVATAR }}>
            <NotificationAvatar actor={n.actor} size={AVATAR} />
            {n.actor?.kind !== "agent" && <TypeBadge type={n.type} />}
          </View>
          <View style={{ flex: 1, gap: 2, marginLeft: 12 }}>
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
              <Text dynamicTypeRamp="subheadline" style={{ flex: 1, fontSize: 15, lineHeight: 20, color: c.label }}>
                <Text style={{ fontWeight: "600" }}>{name}</Text> <Text style={{ fontWeight: unread ? "600" : "400" }}>{label}</Text>
              </Text>
              <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, lineHeight: 20, color: c.tertiaryLabel }}>
                {formatRelative(n.createdAt)}
              </Text>
            </View>
            {title && (
              <Text numberOfLines={1} dynamicTypeRamp="footnote" style={{ fontSize: 13, fontWeight: "600", color: c.label }}>
                {title}
              </Text>
            )}
            {excerpt && (
              <Text numberOfLines={1} dynamicTypeRamp="footnote" style={{ fontSize: 13, lineHeight: 18, color: c.secondaryLabel }}>
                {excerpt}
              </Text>
            )}
          </View>
        </View>
      )}
    </Pressable>
  );
  return (
    <SwipeRow
      leading={unread ? [{ label: "已读", icon: "envelope.open", color: c.systemBlue, onPress: onMarkRead }] : []}
      trailing={[{ label: "删除", icon: "trash", color: c.systemRed, destructive: true, onPress: onDelete }]}
    >
      {(accessibility: SwipeRowAccessibility, shouldPreventPress) => !href ? row(accessibility, () => {
        if (!shouldPreventPress?.()) onOpen();
      }) : (
        <PreviewLink href={href} onPress={(event) => {
          if (shouldPreventPress?.()) {
            event.preventDefault();
            return;
          }
          if (unread) onMarkRead();
        }} menu={<>
          <Link.MenuAction icon="envelope.open" hidden={!unread} onPress={() => { haptics.selection(); onMarkRead(); }}>
            标为已读
          </Link.MenuAction>
          <Link.MenuAction icon="trash" destructive onPress={onDelete}>
            删除
          </Link.MenuAction>
        </>}>
          {row(accessibility)}
        </PreviewLink>
      )}
    </SwipeRow>
  );
}

/** 通知 on iOS: a plain full-width list; the tabs, 全部标为已读 and 设置 live in one menu in the
 * navigation bar (a single leading item, as on 消息, so the bar keeps its large title). */
export default function Notifications() {
  const c = useColors();
  const { tab, setTab, filter, setFilter, tabs, counts, list, paging, markRead, remove, deleteRead, open, unread } = useNotificationCenter();
  const filtered = tab !== "inbox" || filter !== "all";
  const confirmDeleteRead = () => confirmAction("删除所有已读通知？", "删除后无法恢复。", "删除", () => deleteRead.mutate({}));
  return (
    <>
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        style={{ flex: 1, backgroundColor: c.systemBackground }}
        contentContainerStyle={{ paddingBottom: 24 }}
        data={list.data?.items ?? []}
        keyExtractor={(n) => n.id}
        onEndReached={paging.onEndReached}
        onEndReachedThreshold={paging.onEndReachedThreshold}
        refreshing={paging.refreshing}
        onRefresh={() => (paging.onRefresh(), counts.refetch())}
        ListFooterComponent={<ListFooter loading={paging.loadingMore} failed={paging.loadMoreFailed} onRetry={paging.retryLoadMore} />}
        ListHeaderComponent={
          <View style={{ gap: 6, paddingBottom: 10 }}>
            <View style={{ marginHorizontal: -16 }}>
              <ChipRowPadded>
                {NOTIFICATION_FILTER_CHIPS.map(({ key, label }) => {
                  const count = counts.data?.filters[key] ?? 0;
                  return <FilterChip key={key} label={label} count={count} selected={filter === key} onPress={() => { haptics.selection(); setFilter(key); }} />;
                })}
              </ChipRowPadded>
            </View>
            {filter === "all" && tab !== "inbox" && (
              <Text dynamicTypeRamp="footnote" style={{ paddingHorizontal: 16, fontSize: 13, color: c.secondaryLabel }}>
                正在看：{NOTIFICATION_TAB_LABELS[tab]}
              </Text>
            )}
          </View>
        }
        ItemSeparatorComponent={() => <View style={{ marginLeft: TEXT_INSET, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />}
        ListEmptyComponent={<ListState query={list} empty={<EmptyState icon="bell" title="暂时没有通知" description="有人回复、@ 你或审批有结果时会出现在这里。" />} />}
        renderItem={({ item: n }) => <Row n={n} onOpen={() => open(n)} onMarkRead={() => markRead.mutate({ ids: [n.id] })} onDelete={() => remove.mutate({ id: n.id })} />}
      />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Menu
          icon={filtered ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle"}
          accessibilityLabel={`筛选通知，${NOTIFICATION_TAB_LABELS[tab]}`}
          title="筛选通知"
          tintColor={c.tint}
        >
          <Stack.Toolbar.Menu inline title="显示">
            {tabs.map((t) => (
              <Stack.Toolbar.MenuAction
                key={t}
                isOn={filter === "all" && tab === t}
                subtitle={counts.data?.[t] ? `${counts.data[t]} 条未读` : undefined}
                onPress={() => { haptics.selection(); setTab(t); }}
              >
                {NOTIFICATION_TAB_LABELS[t]}
              </Stack.Toolbar.MenuAction>
            ))}
          </Stack.Toolbar.Menu>
          <Stack.Toolbar.MenuAction icon="envelope.open" disabled={!unread || markRead.isPending} onPress={() => { haptics.success(); markRead.mutate({ tab, filter }); }}>
            {filter === "all" ? "全部标为已读" : `将「${NOTIFICATION_FILTER_CHIPS.find((x) => x.key === filter)?.label ?? ""}」标为已读`}
          </Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction icon="trash" destructive disabled={deleteRead.isPending} onPress={confirmDeleteRead}>
            删除已读
          </Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction icon="gearshape" onPress={() => { haptics.selection(); router.push("/settings/notifications"); }}>
            通知设置
          </Stack.Toolbar.MenuAction>
        </Stack.Toolbar.Menu>
      </Stack.Toolbar>
    </>
  );
}
