import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { flatPages, NOTIFICATION_FILTER_CHIPS, NOTIFICATION_TAB_LABELS, pageOptions, type Client } from "@terminus/client";
import { router } from "expo-router";
import { useState } from "react";
import { orpc } from "@/lib/api";
import { notice } from "@/lib/confirm";
import { usePagedList } from "@/lib/paging";
import { notificationHref } from "@/lib/links";
import type { Notification } from "@/lib/types";
import { plural, t } from "@lingui/core/macro";

/** The one choice on the Notifications tab: everything, one kind of thing, or (staff) what waits for a moderator. */
export type NotificationView = "all" | "mentions" | "comments" | "replies" | "reactions" | "events" | "moderation";

const VIEWS: NotificationView[] = ["all", "mentions", "comments", "replies", "reactions", "events", "moderation"];

/** A view's label, from the shared notification labels. */
const viewLabel = (view: NotificationView) =>
  view === "moderation" ? NOTIFICATION_TAB_LABELS.moderation : (NOTIFICATION_FILTER_CHIPS.find((chip) => chip.key === view)?.label ?? view);

type NotificationList = InfiniteData<Awaited<ReturnType<Client["notifications"]["list"]>>>;

/** The notification list for the chosen view, what is unread in it, and the read and delete actions. */
export function useNotificationCenter() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<NotificationView>("all");
  // What the server is asked: the moderation tab, or everything narrowed to one kind.
  const tab = view === "moderation" ? "moderation" : "all";
  const filter = view === "moderation" ? "all" : view;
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
      notice(count ? plural(count, { one: "Deleted # read notification", other: "Deleted # read notifications" }) : t`No read notifications`);
    },
    onSettled: refresh,
  }));
  const isStaff = me.data?.role === "admin" || me.data?.role === "moderator";
  const views = VIEWS.filter((v) => v !== "moderation" || isStaff).map((v) => [v, viewLabel(v)] as const);
  /** A row opens what it is about and marks it read. */
  const open = (n: Notification) => {
    if (!n.readAt) markRead.mutate({ ids: [n.id] });
    const href = notificationHref(n);
    if (href) router.push(href);
  };
  const unread = view === "moderation" ? !!counts.data?.moderation : !!counts.data?.filters[view];
  const markAllRead = () => markRead.mutate({ tab, filter });
  return { view, setView, views, counts, list, paging, markRead, markAllRead, remove, deleteRead, open, unread };
}
