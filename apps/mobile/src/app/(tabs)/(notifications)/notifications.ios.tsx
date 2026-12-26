import { useLingui } from "@lingui/react/macro";
import { formatRelative, notificationLabel } from "@terminus/client";
import { Link, router, Stack } from "expo-router";
import { FlatList, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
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
import { RADIUS } from "@/lib/style";
import { ListFooter } from "@/components/list-footer";
import { useScrollBottomInset } from "@/components/community-hub";
import { MenuChip } from "@/components/menu-chip";
import { TabToolbar } from "@/components/tab-toolbar";
const AVATAR = 40;
/** Leading gutter for the unread dot, then the avatar; the hairline starts where the text does. */
const GUTTER = 22;
const TEXT_INSET = GUTTER + AVATAR + 12;

/** The type of a notification (@, heart, reply) as a small colored disc on the avatar's corner. */
function TypeBadge({ type }: { type: string }) {
  const c = useColors();
  const icon = typeBadgeIcon(type);
  if (!icon) return null;
  const color = icon === "at" ? c.systemBlue : icon === "heart.fill" ? c.systemRed : c.systemGreen;
  return (
    <View pointerEvents="none" style={{ position: "absolute", right: -4, bottom: -4, width: 20, height: 20, borderRadius: RADIUS.field, alignItems: "center", justifyContent: "center", backgroundColor: color, borderWidth: 2, borderColor: c.systemBackground }}>
      <Symbol name={icon} size={10} weight="bold" color="#FFFFFF" />
    </View>
  );
}

function Row({ n, onOpen, onMarkRead, onDelete }: { n: Notification; onOpen: () => void; onMarkRead: () => void; onDelete: () => void }) {
  const { t } = useLingui();
  const c = useColors();
  const unread = !n.readAt;
  const large = useWindowDimensions().fontScale >= 1.6;
  const href = notificationHref(n);
  const name = n.actor?.displayName ?? t`Someone`;
  const label = notificationLabel(n.type, n.data);
  const { title, excerpt } = previewLines(n);
  const time = formatRelative(n.createdAt);
  const row = (accessibility: SwipeRowAccessibility, onPress?: () => void) => (
    <Pressable
      {...accessibility}
      accessibilityRole="link"
      accessibilityLabel={unread ? t`Unread, ${name} ${label}, ${time}` : `${name} ${label}, ${time}`}
      onPress={onPress}
    >
      {/* Static styles only: Link asChild (Slot) drops a function style, so the row layout lives on an inner View. */}
      {({ pressed }) => (
        <View style={{ flexDirection: "row", alignItems: "flex-start", paddingRight: 16, paddingVertical: 12, backgroundColor: pressed ? c.systemFill : c.systemBackground }}>
          <View style={{ width: GUTTER, height: AVATAR, alignItems: "center", justifyContent: "center" }}>
            {unread && <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.tint }} />}
          </View>
          <View style={{ width: AVATAR, height: AVATAR }}>
            <NotificationAvatar actor={n.actor} size={AVATAR} />
            {n.actor?.kind !== "agent" && <TypeBadge type={n.type} />}
          </View>
          <View style={{ flex: 1, gap: 2, marginLeft: 12 }}>
            {/* At large text the time goes under the words, which need the width. */}
            <View style={{ flexDirection: large ? "column" : "row", alignItems: "flex-start", gap: large ? 2 : 8 }}>
              <Text dynamicTypeRamp="subheadline" style={{ flex: large ? undefined : 1, fontSize: 15, lineHeight: 20, color: c.label }}>
                <Text style={{ fontWeight: "600" }}>{name}</Text> <Text style={{ fontWeight: unread ? "600" : "400" }}>{label}</Text>
              </Text>
              <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, lineHeight: 20, color: c.secondaryLabel }}>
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
      leading={unread ? [{ label: t({ message: "Read", context: "mark as read swipe action" }), icon: "envelope.open", color: c.systemBlue, onPress: onMarkRead }] : []}
      trailing={[{ label: t`Delete`, icon: "trash", color: c.systemRed, destructive: true, onPress: onDelete }]}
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
            {t`Mark as read`}
          </Link.MenuAction>
          <Link.MenuAction icon="trash" destructive onPress={onDelete}>
            {t`Delete`}
          </Link.MenuAction>
        </>}>
          {row(accessibility)}
        </PreviewLink>
      )}
    </SwipeRow>
  );
}

/**
 * Notifications on iOS: who answered, in a plain full-width list. One chip narrows it and scrolls away with it; "Mark
 * all as read" is in the bar while something is unread; deleting read ones and settings are in the menu.
 */
export default function Notifications() {
  const { t } = useLingui();
  const c = useColors();
  const bottomInset = useScrollBottomInset({ tabBar: true });
  const { view, setView, views, counts, list, paging, markRead, markAllRead, remove, deleteRead, open, unread } = useNotificationCenter();
  const confirmDeleteRead = () => confirmAction(t`Delete all read notifications?`, t`This can't be undone.`, t`Delete`, () => deleteRead.mutate({}));
  return (
    <>
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        style={{ flex: 1, backgroundColor: c.systemBackground }}
        contentContainerStyle={{ paddingBottom: bottomInset }}
        data={list.data?.items ?? []}
        keyExtractor={(n) => n.id}
        onEndReached={paging.onEndReached}
        onEndReachedThreshold={paging.onEndReachedThreshold}
        refreshing={paging.refreshing}
        onRefresh={() => (paging.onRefresh(), counts.refetch())}
        ListFooterComponent={<ListFooter loading={paging.loadingMore} failed={paging.loadMoreFailed} onRetry={paging.retryLoadMore} />}
        ListHeaderComponent={
          <View style={{ paddingHorizontal: 16, paddingBottom: 4 }}>
            <MenuChip title={t`Show`} options={views} value={view} onChange={setView} />
          </View>
        }
        ItemSeparatorComponent={() => <View style={{ marginLeft: TEXT_INSET, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />}
        ListEmptyComponent={<ListState query={list} empty={<EmptyState icon="bell" title={t`No notifications yet`} description={t`Replies, @mentions and approval results will show up here.`} />} />}
        renderItem={({ item: n }) => <Row n={n} onOpen={() => open(n)} onMarkRead={() => markRead.mutate({ ids: [n.id] })} onDelete={() => remove.mutate({ id: n.id })} />}
      />
      <TabToolbar
        actions={
          unread
            ? [
                {
                  icon: "checkmark.circle",
                  label: t`Mark all as read`,
                  onPress: () => {
                    haptics.success();
                    markAllRead();
                  },
                },
              ]
            : []
        }
      />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel={t`More`} tintColor={c.label}>
          <Stack.Toolbar.MenuAction icon="trash" destructive disabled={deleteRead.isPending} onPress={confirmDeleteRead}>
            {t`Delete read`}
          </Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction icon="gearshape" onPress={() => { haptics.selection(); router.push("/settings/notifications"); }}>
            {t`Notification settings`}
          </Stack.Toolbar.MenuAction>
        </Stack.Toolbar.Menu>
      </Stack.Toolbar>
    </>
  );
}
