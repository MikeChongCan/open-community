import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { useState } from "react";
import { FlatList, View } from "react-native";
import { orpc } from "@/lib/api";
import { useColors, useGroupedHeader } from "@/lib/colors";
import { THREAD_FILTERS, ThreadRow, threadSeparator, useThreads, type ThreadFilter } from "@/components/chat-threads";
import { useGroupedItemStyle } from "@/components/inset-grouped";
import { ListFooter } from "@/components/list-footer";
import { Segmented } from "@/components/screen-controls";
import { EmptyState, ListState } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";

/**
 * Threads: every thread I started, replied in, was @mentioned in or follow, across chat spaces, DMs and group DMs, latest
 * reply first. A row opens the thread; unread replies are counted until I open it.
 */
export default function Threads() {
  const { t } = useLingui();
  const c = useColors();
  const groupedHeader = useGroupedHeader();
  const grouped = useGroupedItemStyle();
  const me = useQuery(orpc.me.get.queryOptions());
  const [filter, setFilter] = useState<ThreadFilter>("all");
  const list = useThreads(filter);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const unread = list.data?.pages[0]?.unreadThreads ?? 0;
  const options = Object.entries(THREAD_FILTERS).map(([k, label]) => [k, k === "unread" && unread ? `${label} ${unread}` : label]) as [ThreadFilter, string][];
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: t`Threads`, ...groupedHeader }} />
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        style={{ flex: 1, backgroundColor: ios ? c.systemGroupedBackground : c.systemBackground }}
        contentContainerStyle={{ paddingBottom: 24 }}
        data={items}
        keyExtractor={(thread) => thread.root.id}
        refreshing={list.isRefetching && !list.isFetchingNextPage}
        onRefresh={() => list.refetch()}
        onEndReached={() => {
          if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
        }}
        onEndReachedThreshold={0.5}
        ListHeaderComponent={
          <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
            <Segmented label={t`Thread filter`} options={options} value={filter} onChange={setFilter} />
          </View>
        }
        ListFooterComponent={<ListFooter loading={list.isFetchingNextPage} failed={list.isFetchNextPageError} onRetry={() => void list.fetchNextPage()} />}
        ItemSeparatorComponent={() => <View style={threadSeparator(c)} />}
        ListEmptyComponent={
          <ListState
            query={list}
            empty={
              <EmptyState
                icon="bubble.left.and.bubble.right"
                title={filter === "unread" ? t`No unread threads` : t`No threads yet`}
                description={filter === "unread" ? t`Threads with new replies show up here.` : t`Long-press a message and choose "Reply in thread" to start one. Threads you join, are mentioned in or follow show up here.`}
              />
            }
          />
        }
        renderItem={({ item, index }) => (
          <View style={ios ? grouped(index, items.length) : undefined}>
            <ThreadRow thread={item} myId={me.data?.id} />
          </View>
        )}
      />
    </>
  );
}
