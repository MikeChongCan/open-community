import { useQueryClient, type InfiniteData, type QueryKey, type UseInfiniteQueryResult } from "@tanstack/react-query";
import { useState } from "react";

/**
 * FlatList props that page an infinite query: the next page when the end nears, a footer while it loads, and
 * pull-to-refresh that drops the extra pages first so it reloads page 1 only (not every page loaded so far).
 */
export function usePagedList(query: Pick<UseInfiniteQueryResult, "hasNextPage" | "isFetchingNextPage" | "isFetchNextPageError" | "fetchNextPage" | "refetch">, queryKey: QueryKey) {
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  return {
    onEndReached: () => {
      if (query.hasNextPage && !query.isFetchingNextPage && !query.isFetchNextPageError) void query.fetchNextPage();
    },
    onEndReachedThreshold: 0.6,
    refreshing,
    onRefresh: async () => {
      setRefreshing(true);
      queryClient.setQueryData<InfiniteData<unknown>>(queryKey, (data) => data && { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) });
      try {
        await query.refetch();
      } finally {
        setRefreshing(false);
      }
    },
    loadingMore: query.isFetchingNextPage,
    loadMoreFailed: query.isFetchNextPageError,
    retryLoadMore: () => void query.fetchNextPage(),
  };
}
