import { i18n, type MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { formatDate, formatRelative } from "@terminus/client";
import { router } from "expo-router";
import { useState } from "react";
import { FlatList, Pressable, Text, View } from "react-native";
import { useColors } from "@/lib/colors";
import { useScrolledUnder } from "@/lib/scroll-title";
import type { SavedItem } from "@/lib/types";
import { RADIUS, RIPPLE } from "@/lib/style";
import { BottomEdgeScrim } from "@/components/bottom-fade";
import { SAVED_KIND_LABELS, SAVED_TYPES, savedHref, useSavedList, useSavedToggle, type SavedType } from "@/components/saved-hooks";
import { FilterPills, Hairline, MIN_TARGET, PushedNavHeader, useScrollBottomInset } from "@/components/community-hub";
import { SwipeRow, type SwipeRowAccessibility } from "@/components/swipe-row";
import { ActorAvatar } from "@/components/actor";
import { Symbol } from "@/components/symbol";
import { hm } from "@/components/events";
import { EmptyState, ListState } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";

const EMPTY: Record<SavedType, { title: MessageDescriptor; description: MessageDescriptor }> = {
  all: { title: msg`Nothing saved yet`, description: msg`Choose "Save" in the menu of a post, comment, event, lesson or chat message, and it will be here.` },
  post: { title: msg`No saved posts yet`, description: msg`Tap save under a post, or choose "Save" in its "More" menu, and it will be here.` },
  comment: { title: msg`No saved comments yet`, description: msg`Choose "Save" in a comment's "More" menu, and it will be here.` },
  event: { title: msg`No saved events yet`, description: msg`Tap save at the top right of an event page, and it will be here.` },
  lesson: { title: msg`No saved lessons yet`, description: msg`Tap save at the top right of a lesson page, and it will be here.` },
  message: { title: msg`No saved messages yet`, description: msg`Long-press a chat message and choose "Save", so important words don't get buried in the chat.` },
};

function meta(item: SavedItem) {
  const when = item.kind === "event" && item.startsAt ? `${formatDate(item.startsAt, { month: "long", day: "numeric" })} ${hm(item.startsAt)}` : formatRelative(item.createdAt);
  // A message's title already names its conversation.
  const where = item.kind === "message" ? (item.spaceId ? i18n._(msg`Chat space`) : i18n._(msg({ message: "Direct message", context: "noun" }))) : item.spaceName;
  return [SAVED_KIND_LABELS[item.kind], where, when].filter(Boolean).join(" · ");
}

/** What is under the title: the text after it when the excerpt starts with the title (a post without one), nothing when it is the same. */
function excerptBelow(title: string, excerpt: string): string {
  const e = excerpt.trim();
  const head = title.trim();
  if (!e || head.includes(e)) return "";
  return e.startsWith(head) ? e.slice(head.length).trim() : e;
}

function SavedRow({ item, last }: { item: SavedItem; last: boolean }) {
  const { t } = useLingui();
  const c = useColors();
  const href = savedHref(item);
  const unsave = useSavedToggle(item.kind, item.subjectId, true);
  const open = () => href && router.push(href);
  const below = excerptBelow(item.title, item.excerpt);
  const title = item.title;
  const details = meta(item);
  const row = (accessibility: SwipeRowAccessibility, shouldPreventPress?: () => boolean) => (
    <Pressable android_ripple={RIPPLE}
      {...accessibility}
      accessibilityRole="link"
      accessibilityLabel={`${title}, ${details}`}
      disabled={!href}
      onPress={() => { if (!shouldPreventPress?.()) open(); }}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 20, paddingRight: ios ? 20 : 8, paddingVertical: 12, backgroundColor: pressed ? c.surfaceSecondary : c.systemBackground })}
    >
      {item.author ? <ActorAvatar actor={item.author} size={40} /> : !ios && (
        // Material 3 list item: a 40dp leading circle with the kind's icon.
        <View style={{ width: 40, height: 40, borderRadius: RADIUS.full, alignItems: "center", justifyContent: "center", backgroundColor: c.secondarySystemBackground }}>
          <Symbol name={{ post: "doc.text", comment: "text.bubble", event: "calendar", lesson: "book", message: "bubble.left.and.bubble.right" }[item.kind]} size={20} color={c.secondaryLabel} />
        </View>
      )}
      <View style={{ flex: 1, gap: 3 }}>
        <Text numberOfLines={2} dynamicTypeRamp="body" style={{ fontSize: 17, fontWeight: "600", color: c.label }}>{item.title}</Text>
        {!!below && <Text numberOfLines={2} dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>{below}</Text>}
        <Text numberOfLines={1} dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>{meta(item)}</Text>
      </View>
      {!ios && (
        <Pressable accessibilityRole="button" accessibilityLabel={t`Unsave`} onPress={unsave.toggle} style={{ width: MIN_TARGET, height: MIN_TARGET, alignItems: "center", justifyContent: "center" }}>
          <Symbol name="bookmark.fill" size={20} color={c.tint} />
        </Pressable>
      )}
    </Pressable>
  );
  return (
    <SwipeRow trailing={[{ label: t`Unsave`, icon: "bookmark.slash", color: c.systemOrange, destructive: true, onPress: unsave.toggle }]}>
      {row}
    </SwipeRow>
  );
}

/** Saved: everything I saved (posts, comments, events, lessons, chat messages), by type, newest first; a row opens it, "Unsave" removes it. */
export default function Saved() {
  const { scrolled, scroll } = useScrolledUnder();
  const { t } = useLingui();
  const c = useColors();
  const bottomInset = useScrollBottomInset();
  const [type, setType] = useState<SavedType>("all");
  const list = useSavedList(type);
  const items = (list.data?.pages.flatMap((page) => page.items) ?? []).filter((item) => !("unsaved" in item && item.unsaved));
  return (
    <View style={{ flex: 1, backgroundColor: c.systemBackground }}>
      <PushedNavHeader title={t`Saved`} scrolled={scrolled} />
      <FlatList
        {...scroll}
        contentInsetAdjustmentBehavior="automatic"
        style={{ flex: 1, backgroundColor: c.systemBackground }}
        contentContainerStyle={{ paddingBottom: bottomInset }}
        data={items}
        keyExtractor={(item) => item.id}
        refreshing={list.isRefetching && !list.isFetchingNextPage}
        onRefresh={() => list.refetch()}
        onEndReached={() => { if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage(); }}
        onEndReachedThreshold={0.5}
        ListHeaderComponent={
          <View style={{ paddingTop: 8 }}>
            <FilterPills options={Object.entries(SAVED_TYPES) as [SavedType, string][]} value={type} onChange={setType} bottomSpacing={16} />
          </View>
        }
        ItemSeparatorComponent={() => <Hairline />}
        ListEmptyComponent={<ListState query={list} empty={<EmptyState icon="bookmark" title={t(EMPTY[type].title)} description={t(EMPTY[type].description)} />} />}
        renderItem={({ item, index }) => <SavedRow item={item} last={index === items.length - 1} />}
      />
      <BottomEdgeScrim mode="nav" />
    </View>
  );
}
