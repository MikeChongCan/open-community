import { formatRelative } from "@terminus/client";
import { router, Stack } from "expo-router";
import { useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useColors, useGroupedHeader } from "@/lib/colors";
import type { SavedItem } from "@/lib/types";
import { SAVED_KIND_LABELS, SAVED_TYPES, savedHref, useSavedList, useSavedToggle, type SavedType } from "@/components/saved-hooks";
import { RowSeparator, useGroupedItemStyle } from "@/components/inset-grouped";
import { Segmented } from "@/components/screen-controls";
import { SwipeRow, type SwipeRowAccessibility } from "@/components/swipe-row";
import { ActorAvatar } from "@/components/actor";
import { Symbol } from "@/components/symbol";
import { hm } from "@/components/events";
import { EmptyState, ListState } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";

const EMPTY: Record<SavedType, { title: string; description: string }> = {
  all: { title: "还没有收藏", description: "在帖子、评论、活动或课时的菜单里选择「收藏」，之后都在这里。" },
  post: { title: "还没有收藏的帖子", description: "在帖子下点收藏，或在「更多」菜单里选「收藏」，之后都在这里。" },
  comment: { title: "还没有收藏的评论", description: "在评论的「更多」菜单里选择「收藏」，之后都在这里。" },
  event: { title: "还没有收藏的活动", description: "在活动页右上角点收藏，之后都在这里。" },
  lesson: { title: "还没有收藏的课时", description: "在课时页右上角点收藏，之后都在这里。" },
};

function meta(item: SavedItem) {
  const when = item.kind === "event" && item.startsAt ? `${item.startsAt.getMonth() + 1}月${item.startsAt.getDate()}日 ${hm(item.startsAt)}` : formatRelative(item.createdAt);
  return [SAVED_KIND_LABELS[item.kind], item.spaceName, when].join(" · ");
}

/** What is under the title: the text after it when the excerpt starts with the title (a post without one), nothing when it is the same. */
function excerptBelow(title: string, excerpt: string): string {
  const e = excerpt.trim();
  const t = title.trim();
  if (!e || t.includes(e)) return "";
  return e.startsWith(t) ? e.slice(t.length).trim() : e;
}

function SavedRow({ item, last }: { item: SavedItem; last: boolean }) {
  const c = useColors();
  const href = savedHref(item);
  const unsave = useSavedToggle(item.kind, item.subjectId, true);
  const open = () => href && router.push(href);
  const below = excerptBelow(item.title, item.excerpt);
  const row = (accessibility: SwipeRowAccessibility, shouldPreventPress?: () => boolean) => (
    <Pressable
      {...accessibility}
      accessibilityRole="link"
      accessibilityLabel={`${item.title}，${meta(item)}`}
      disabled={!href}
      onPress={() => { if (!shouldPreventPress?.()) open(); }}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: ios ? 8 : 16, paddingLeft: 16, paddingRight: ios ? 16 : 4, paddingVertical: 12, opacity: unsave.pending ? 0.5 : 1, backgroundColor: pressed ? c.systemFill : ios ? c.secondarySystemGroupedBackground : c.systemBackground })}
    >
      {item.author ? <ActorAvatar actor={item.author} size={40} showLevel={false} /> : !ios && (
        // Material 3 list item: a 40dp leading circle with the kind's icon.
        <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: c.secondarySystemBackground }}>
          <Symbol name={{ post: "doc.text", comment: "text.bubble", event: "calendar", lesson: "book" }[item.kind]} size={20} color={c.secondaryLabel} />
        </View>
      )}
      <View style={{ flex: 1, gap: 3 }}>
        <Text numberOfLines={2} dynamicTypeRamp="body" style={{ fontSize: 17, fontWeight: "600", color: c.label }}>{item.title}</Text>
        {!!below && <Text numberOfLines={2} dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>{below}</Text>}
        <Text numberOfLines={1} dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.tertiaryLabel }}>{meta(item)}</Text>
      </View>
      {!ios && (
        <Pressable accessibilityRole="button" accessibilityLabel="取消收藏" disabled={unsave.pending} hitSlop={8} onPress={unsave.toggle} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
          <Symbol name="bookmark.fill" size={20} color={c.tint} />
        </Pressable>
      )}
      {ios && !last && <RowSeparator />}
    </Pressable>
  );
  return (
    <SwipeRow trailing={[{ label: "取消收藏", icon: "bookmark.slash", color: c.systemOrange, destructive: true, onPress: unsave.toggle }]}>
      {row}
    </SwipeRow>
  );
}

/** 已收藏: everything I saved (posts, comments, events, lessons), by type, newest first; a row opens it, 取消收藏 removes it. */
export default function Saved() {
  const c = useColors();
  const groupedHeader = useGroupedHeader();
  const grouped = useGroupedItemStyle();
  const [type, setType] = useState<SavedType>("all");
  const list = useSavedList(type);
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: "已收藏", ...groupedHeader }} />
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        style={{ flex: 1, backgroundColor: ios ? c.systemGroupedBackground : c.systemBackground }}
        contentContainerStyle={{ paddingBottom: 24 }}
        data={items}
        keyExtractor={(item) => item.id}
        refreshing={list.isRefetching && !list.isFetchingNextPage}
        onRefresh={() => list.refetch()}
        onEndReached={() => { if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage(); }}
        onEndReachedThreshold={0.5}
        ListHeaderComponent={
          <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
            <Segmented label="收藏类型" options={Object.entries(SAVED_TYPES) as [SavedType, string][]} value={type} onChange={setType} />
          </View>
        }
        ItemSeparatorComponent={ios ? undefined : () => <View style={{ marginLeft: 72, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />}
        ListEmptyComponent={<ListState query={list} empty={<EmptyState icon="bookmark" title={EMPTY[type].title} description={EMPTY[type].description} />} />}
        renderItem={({ item, index }) =>
          ios ? (
            <View style={grouped(index, items.length)}>
              <SavedRow item={item} last={index === items.length - 1} />
            </View>
          ) : (
            <SavedRow item={item} last={index === items.length - 1} />
          )
        }
      />
    </>
  );
}
