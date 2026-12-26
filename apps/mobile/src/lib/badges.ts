/** A red number on a tab means "someone needs you": nothing else is counted. */
export const badge = (count: number | undefined) => (count ? (count > 99 ? "99+" : String(count)) : undefined);

/**
 * Unread direct and group messages. A chat space is a room with many people in it, not a message to you, and a muted
 * conversation was asked to stay quiet.
 */
export const messagesForYou = (conversations: readonly { kind: string; muted: boolean; unreadCount: number }[]) =>
  conversations.reduce((sum, c) => sum + (c.kind === "space" || c.muted ? 0 : c.unreadCount), 0);
