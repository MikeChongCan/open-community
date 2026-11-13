import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { flatPages, NOTIFICATION_FILTER_CHIPS, NOTIFICATION_TAB_LABELS, pageOptions, type Client } from "@terminus/client";
import { router } from "expo-router";
import { useState } from "react";
import { orpc } from "@/lib/api";
import { notice } from "@/lib/confirm";
import { usePagedList } from "@/lib/paging";
import { notificationHref } from "@/lib/links";
import type { Notification } from "@/lib/types";

export type NotificationTab = keyof typeof NOTIFICATION_TAB_LABELS;
export type NotificationFilter = (typeof NOTIFICATION_FILTER_CHIPS)[number]["key"];
type NotificationList = InfiniteData<Awaited<ReturnType<Client["notifications"]["list"]>>>;

/** The notification center's tab, list, unread counts, read actions, and deletion actions. */
export function useNotificationCenter() {
  const queryClient = useQueryClient();
  const [tab, setTabState] = useState<NotificationTab>("inbox");
  const [filter, setFilterState] = useState<NotificationFilter>("all");
  // A chip (提及 / 评论 …) looks across every tab, and a tab clears the chip: the two never combine into an empty list.
  const setTab = (t: NotificationTab) => (setTabState(t), setFilterState("all"));
  const setFilter = (f: NotificationFilter) => (setFilterState(f), f !== "all" && setTabState("all"));
  const me = useQuery(orpc.me.get.queryOptions());
  const counts = useQuery(orpc.notifications.counts.queryOptions());
  const listOptions = orpc.notifications.list.infiniteOptions({ input: (cursor) => ({ limit: 50, tab, filter, cursor }), ...pageOptions, select: flatPages });
  const list = useInfiniteQuery(listOptions);
  const paging = usePagedList(list, listOptions.queryKey);
  const listKey = orpc.notifications.list.key();
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.notifications.key() });
  const removeFromCachedLists = async (keep: (item: Notification) => boolean) => {
    await queryClient.cancelQueries({ queryKey: listKey });
    const previous = queryClient.getQueriesData<NotificationList>({ queryKey: listKey });
    queryClient.setQueriesData<NotificationList>({ queryKey: listKey }, (current) => current && ({ ...current, pages: current.pages.map((page) => ({ ...page, items: page.items.filter(keep) })) }));
    return { previous };
  };
  const restoreCachedLists = (context?: { previous: [readonly unknown[], NotificationList | undefined][] }) => {
    if (!context) return;
    for (const [queryKey, data] of context.previous) {
      if (data) queryClient.setQueryData(queryKey, data);
    }
  };
  const markRead = useMutation(orpc.notifications.markRead.mutationOptions({ onSuccess: refresh }));
  const remove = useMutation(orpc.notifications.delete.mutationOptions({
    onMutate: ({ id }) => removeFromCachedLists((item) => item.id !== id),
    onError: (error, _input, context) => {
      restoreCachedLists(context);
      notice(error.message);
    },
    onSettled: refresh,
  }));
  const deleteRead = useMutation(orpc.notifications.deleteRead.mutationOptions({
    onMutate: () => removeFromCachedLists((item) => !item.readAt),
    onError: (error, _input, context) => {
      restoreCachedLists(context);
      notice(error.message);
    },
    onSuccess: ({ count }) => {
      notice(count ? `已删除 ${count} 条已读通知` : "没有已读通知");
    },
    onSettled: refresh,
  }));
  const isStaff = me.data?.role === "admin" || me.data?.role === "moderator";
  const tabs = (Object.keys(NOTIFICATION_TAB_LABELS) as NotificationTab[]).filter((t) => t !== "moderation" || isStaff);
  /** A row opens what it is about and marks it read. */
  const open = (n: Notification) => {
    if (!n.readAt) markRead.mutate({ ids: [n.id] });
    const href = notificationHref(n);
    if (href) router.push(href);
  };
  const unread = filter === "all" ? !!counts.data?.[tab] : !!counts.data?.filters[filter];
  return { tab, setTab, filter, setFilter, tabs, counts, list, paging, markRead, remove, deleteRead, open, unread };
}
