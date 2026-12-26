import { useState } from "react";

/**
 * The spinner of pull to refresh: on only for the reload the person asked for, not for the background polls a live list
 * also runs.
 */
export function usePullRefresh(refetch: () => Promise<unknown>) {
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = () => {
    setRefreshing(true);
    void refetch().finally(() => setRefreshing(false));
  };
  return { refreshing, onRefresh };
}
