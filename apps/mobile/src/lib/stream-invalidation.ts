type Key = readonly unknown[];

/**
 * What a live stream event makes stale. A new post only moves unread counts (the spaces list's per space, and the
 * community switcher's dot), so it refetches just those; chat events refetch chat, and notifications unless they are reads.
 */
export function invalidateForEvent(
  client: { invalidateQueries: (filters: { queryKey: Key }) => unknown },
  keys: { spaces: Key; communities: Key; chat: Key; notifications: Key },
  event: { type: string },
) {
  if (event.type === "post.created") {
    client.invalidateQueries({ queryKey: keys.spaces });
    client.invalidateQueries({ queryKey: keys.communities });
    return;
  }
  client.invalidateQueries({ queryKey: keys.chat });
  if (event.type !== "read") client.invalidateQueries({ queryKey: keys.notifications });
}
