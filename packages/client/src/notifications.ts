import { FIRST_REPLY_LABEL, NOTIFICATION_CATEGORY_INFO, NOTIFICATION_FILTER_LABELS, NOTIFICATION_FILTERS, NOTIFICATION_TYPES } from "@terminus/contract/notification-types";

/** Human-readable action for a notification type, shared by web and mobile (from the contract's type registry). */
export function notificationLabel(type: string, data?: Record<string, unknown>) {
  if (data?.firstReply) return FIRST_REPLY_LABEL;
  return NOTIFICATION_TYPES[type]?.label ?? type;
}

/** Notification center tabs (design: 收件箱 / 内容 / 提及 / 关注 / 审核 / 全部); 审核 is for admins and moderators. */
export const NOTIFICATION_TAB_LABELS = { inbox: "收件箱", content: "内容", mentions: "提及", following: "关注", moderation: "审核", all: "全部" } as const;

/** Filter chips in display order (全部 / 提及 / 评论 / 回复 / 点赞 / 活动 / 私信), with their labels. */
export const NOTIFICATION_FILTER_CHIPS = NOTIFICATION_FILTERS.map((key) => ({ key, label: NOTIFICATION_FILTER_LABELS[key] }));

/** Preference-matrix rows and channels, in Chinese. */
export const NOTIFICATION_CATEGORY_LABELS = Object.fromEntries(
  Object.entries(NOTIFICATION_CATEGORY_INFO).map(([k, v]) => [k, { label: v.label, description: v.description }]),
) as Record<keyof typeof NOTIFICATION_CATEGORY_INFO, { label: string; description: string }>;
export const NOTIFICATION_CHANNEL_LABELS = { inApp: "站内", email: "邮件", push: "推送" } as const;

/** The post a notification points to, if any (comment notifications carry it in data). */
export function notificationPostId(n: { subjectType: string; subjectId: string; data: Record<string, unknown> }) {
  if (n.subjectType === "post") return n.subjectId;
  return typeof n.data.postId === "string" ? n.data.postId : null;
}

/** The conversation a chat notification points to, and the thread for replies. */
export function notificationConversation(n: { subjectType: string; subjectId: string; data: Record<string, unknown> }) {
  if (n.subjectType !== "message" || typeof n.data.roomId !== "string") return null;
  return { roomId: n.data.roomId, thread: typeof n.data.parentId === "string" ? n.data.parentId : undefined };
}
