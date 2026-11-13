/**
 * Every notification type the core emits, with its category (a row of the preference matrix and a tab of the
 * notification center) and whether members can turn it off. Shared by the server (preferences, delivery,
 * email text) and the apps (labels, tabs).
 *
 * Mandatory types are system notifications: moderation and join decisions, access changes (course grants and dripped
 * sections opening included), course reminders (due assignments, an instructor's nudge) and certificates, followed posts and members, event invitations,
 * confirmations, changes and reminders, and payments. They always reach the in-app inbox and email; only their push can be muted.
 */

export const NOTIFICATION_CATEGORIES = ["activity", "mentions", "messages", "new_posts", "following", "moderation", "system"] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const NOTIFICATION_CHANNELS = ["inApp", "email", "push"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];
export type NotificationChannels = Record<NotificationChannel, boolean>;

type CategoryInfo = {
  label: string;
  description: string;
  /** Every type in it is mandatory (in-app and email cannot be turned off). */
  mandatory: boolean;
  /** Shown only to admins and moderators (their review queues). */
  staffOnly: boolean;
  /** Used until the member (or an admin's community default) says otherwise. */
  defaults: NotificationChannels;
};

const on = (inApp: boolean, email: boolean, push: boolean): NotificationChannels => ({ inApp, email, push });

export const NOTIFICATION_CATEGORY_INFO: Record<NotificationCategory, CategoryInfo> = {
  activity: { label: "新动态", description: "点赞、评论和回复", mandatory: false, staffOnly: false, defaults: on(true, false, true) },
  mentions: { label: "提及", description: "有人 @ 你，或在聊天中提醒所有人", mandatory: false, staffOnly: false, defaults: on(true, true, true) },
  messages: { label: "私信", description: "私信、群组私信和你参与的线程", mandatory: false, staffOnly: false, defaults: on(true, false, true) },
  new_posts: { label: "新帖子", description: "按空间设置", mandatory: false, staffOnly: false, defaults: on(true, false, false) },
  following: { label: "关注", description: "你关注的帖子有新评论、你关注的成员发了新帖（取消关注即可停止）", mandatory: true, staffOnly: false, defaults: on(true, true, true) },
  moderation: { label: "审核", description: "入群申请、举报和待审内容", mandatory: false, staffOnly: true, defaults: on(true, true, false) },
  system: { label: "系统通知", description: "审核结果、入群决定、权限变化、课程提醒与证书、活动邀请、确认与提醒、付款", mandatory: true, staffOnly: false, defaults: on(true, true, true) },
};

type TypeInfo = { category: NotificationCategory; label: string; labelEn: string };

export const NOTIFICATION_TYPES: Record<string, TypeInfo> = {
  "post.commented": { category: "activity", label: "评论了你的帖子", labelEn: "commented on your post" },
  "comment.replied": { category: "activity", label: "回复了你的评论", labelEn: "replied to your comment" },
  "post.reacted": { category: "activity", label: "回应了你的帖子", labelEn: "reacted to your post" },
  "comment.reacted": { category: "activity", label: "回应了你的评论", labelEn: "reacted to your comment" },
  "message.reacted": { category: "activity", label: "回应了你的消息", labelEn: "reacted to your message" },
  "level.up": { category: "activity", label: "的点赞让你升级了", labelEn: "helped you level up with a like" },
  "poll.closed": { category: "activity", label: "通知你：你发起的投票已截止", labelEn: "says your poll has closed" },
  "assignment.submitted": { category: "activity", label: "提交了作业", labelEn: "submitted an assignment" },
  "assignment.feedback": { category: "activity", label: "回复了你的作业", labelEn: "replied to your assignment" },
  "assignment.feedback_drafted": { category: "activity", label: "起草了作业反馈，等你确认后发送", labelEn: "drafted assignment feedback for your approval" },
  "quiz.failed": { category: "activity", label: "没有通过测验", labelEn: "did not pass the quiz" },
  "post.mentioned": { category: "mentions", label: "在帖子中提到了你", labelEn: "mentioned you in a post" },
  "comment.mentioned": { category: "mentions", label: "在评论中提到了你", labelEn: "mentioned you in a comment" },
  "message.mentioned": { category: "mentions", label: "在聊天中提到了你", labelEn: "mentioned you in a chat" },
  "message.group_mentioned": { category: "mentions", label: "在聊天中提醒了所有人", labelEn: "mentioned everyone in a chat" },
  "message.dm": { category: "messages", label: "给你发了私信", labelEn: "sent you a direct message" },
  "message.group": { category: "messages", label: "在群组私信中发了消息", labelEn: "sent a group message" },
  "message.replied": { category: "messages", label: "回复了你参与的线程", labelEn: "replied to a thread you joined" },
  "post.published": { category: "new_posts", label: "发布了新帖子", labelEn: "published a new post" },
  "post.followed_commented": { category: "following", label: "评论了你关注的帖子", labelEn: "commented on a post you follow" },
  "member.posted": { category: "following", label: "发布了新帖子（你关注了 TA）", labelEn: "published a new post (you follow them)" },
  "join.requested": { category: "moderation", label: "申请加入社区", labelEn: "requested to join the community" },
  "space.join_requested": { category: "moderation", label: "申请加入私密空间", labelEn: "requested to join a private space" },
  "report.created": { category: "moderation", label: "提交了一条举报", labelEn: "submitted a report" },
  "review.pending": { category: "moderation", label: "发布的内容等待审核", labelEn: "has content awaiting review" },
  "moderation.suggested": { category: "moderation", label: "提交了一条审核建议", labelEn: "submitted a moderation suggestion" },
  // Agents (#17): approval cards for agent DMs, and "问知了" conversations handed to a person.
  "agent.dm_requested": { category: "moderation", label: "想发一条私信，等你审批", labelEn: "wants to send a message and needs your approval" },
  "assistant.handoff": { category: "messages", label: "请求转人工：知了的回答没有帮上忙", labelEn: "requested a human response" },
  "assistant.replied": { category: "messages", label: "在问知了对话中回复了你", labelEn: "replied to your assistant conversation" },
  "join.approved": { category: "system", label: "通过了你的入群申请", labelEn: "approved your community request" },
  "join.rejected": { category: "system", label: "未通过你的入群申请", labelEn: "declined your community request" },
  "space.join_approved": { category: "system", label: "通过了你加入空间的申请", labelEn: "approved your space request" },
  "space.join_rejected": { category: "system", label: "未通过你加入空间的申请", labelEn: "declined your space request" },
  "space.added": { category: "system", label: "把你加入了空间", labelEn: "added you to a space" },
  "access.granted": { category: "system", label: "把你加入了访问组", labelEn: "added you to an access group" },
  "access.revoked": { category: "system", label: "调整了你的访问组，你失去了部分空间的访问权限", labelEn: "changed your access groups and removed some space access" },
  "review.approved": { category: "system", label: "通过了你的内容，现在大家都能看到了", labelEn: "approved your content" },
  "review.rejected": { category: "system", label: "没有通过你的内容", labelEn: "did not approve your content" },
  "moderation.warned": { category: "system", label: "向你发出了提醒", labelEn: "sent you a warning" },
  "post.authorChanged": { category: "system", label: "把一篇帖子的作者改成了你", labelEn: "made you the author of a post" },
  "profile.field_requested": { category: "system", label: "请你补充个人资料", labelEn: "asked you to complete your profile" },
  "course.granted": { category: "system", label: "为你开通了课程", labelEn: "gave you access to a course" },
  "course.section_unlocked": { category: "system", label: "的课程开放了新章节", labelEn: "opened a new course section" },
  "course.certificate_issued": { category: "system", label: "为你颁发了课程证书", labelEn: "issued your course certificate" },
  "course.nudge": { category: "system", label: "提醒你继续学习课程", labelEn: "reminded you to continue your course" },
  "assignment.due_soon": { category: "system", label: "布置的作业将在 24 小时内截止", labelEn: "assigned work due within 24 hours" },
  // Cohorts: places in a run are access changes (system); applications and agent summaries go to those who teach.
  "course_run.enrolled": { category: "system", label: "把你加入了课程期次", labelEn: "enrolled you in a course run" },
  "course_run.waitlisted": { category: "system", label: "通知你：课程期次已满，你在候补名单中", labelEn: "says the course run is full and you are on the waitlist" },
  "course_run.promoted": { category: "system", label: "通知你：候补转正，你已加入课程期次", labelEn: "moved you from the waitlist into the course run" },
  "course_run.approved": { category: "system", label: "通过了你的课程期次申请", labelEn: "approved your course run application" },
  "course_run.rejected": { category: "system", label: "未通过你的课程期次申请", labelEn: "declined your course run application" },
  "course_run.removed": { category: "system", label: "把你移出了课程期次", labelEn: "removed you from a course run" },
  "course_run.applied": { category: "activity", label: "申请加入课程期次", labelEn: "applied to a course run" },
  "course_run.summary_suggested": { category: "activity", label: "整理了学员反思摘要，供你参考", labelEn: "prepared a summary of learner reflections" },
  "course_run.recap": { category: "activity", label: "在期次讨论区发布了活动纪要", labelEn: "published a recap in the course discussion" },
  // Events: invitations, confirmations, changes and reminders are system notifications.
  "event.invited": { category: "system", label: "邀请你参加活动", labelEn: "invited you to an event" },
  "event.confirmed": { category: "system", label: "确认了你的活动报名", labelEn: "confirmed your event registration" },
  "event.promoted": { category: "system", label: "通知你：候补转正，你已报名活动", labelEn: "moved you from the waitlist into the event" },
  "event.updated": { category: "system", label: "修改了你报名的活动的时间或地点", labelEn: "changed the time or location of your event" },
  "event.canceled": { category: "system", label: "取消了你报名的活动", labelEn: "canceled your event" },
  "event.reminder": { category: "system", label: "发来活动提醒", labelEn: "sent an event reminder" },
  // Reserved for paid tiers: receipts are system notifications.
  "payment.succeeded": { category: "system", label: "付款成功", labelEn: "payment succeeded" },
  "payment.failed": { category: "system", label: "付款未成功", labelEn: "payment failed" },
};

/** Key moment 3 (design v0.4): the first reply on a member's first post (`post.commented` with `data.firstReply`). */
export const FIRST_REPLY_LABEL = "回复了你的第一篇帖子";

/** The label for one notification: its type's, or the first-reply copy. */
export const notificationText = (type: string, data?: Record<string, unknown>, language: "zh-CN" | "en" = "zh-CN") =>
  data?.firstReply ? (language === "en" ? "replied to your first post" : FIRST_REPLY_LABEL) : language === "en" ? (NOTIFICATION_TYPES[type]?.labelEn ?? type) : notificationTypeInfo(type).label;

/** A type's category, label and whether it can be turned off. Unknown types (from modules) are optional activity. */
export function notificationTypeInfo(type: string) {
  const info = NOTIFICATION_TYPES[type] ?? { category: "activity" as const, label: type };
  return { ...info, mandatory: NOTIFICATION_CATEGORY_INFO[info.category].mandatory };
}

/** Notification center tabs and the categories each shows. `all` shows everything. */
export const NOTIFICATION_TABS = {
  inbox: ["activity", "messages", "system"],
  content: ["new_posts"],
  mentions: ["mentions"],
  following: ["following"],
  moderation: ["moderation"],
} as const satisfies Record<string, readonly NotificationCategory[]>;
export type NotificationTab = keyof typeof NOTIFICATION_TABS | "all";

/** Weekly digest ranking: explainable, the same for people and agents. */
export const DIGEST_RULES = {
  commentWeight: 2,
  likeWeight: 1,
  /** Added to a pinned post's score. */
  pinnedBoost: 5,
  /** No digest when the member's spaces had fewer new posts than this in the last 7 days. */
  minNewPosts: 2,
} as const;

/**
 * Notification-center filter chips (全部 / 提及 / 评论 / 回复 / 点赞 / 活动 / 私信), finer than the preference
 * categories: each type belongs to at most one filter; the rest (system, moderation, new posts…) show under 全部 only.
 */
export const NOTIFICATION_FILTERS = ["all", "mentions", "comments", "replies", "reactions", "events", "messages"] as const;
export type NotificationFilter = (typeof NOTIFICATION_FILTERS)[number];

export const NOTIFICATION_FILTER_LABELS: Record<NotificationFilter, string> = {
  all: "全部",
  mentions: "提及",
  comments: "评论",
  replies: "回复",
  reactions: "点赞",
  events: "活动",
  messages: "私信",
};

const FILTER_BY_TYPE: Record<string, Exclude<NotificationFilter, "all">> = {
  "post.commented": "comments",
  "post.followed_commented": "comments",
  "comment.replied": "replies",
  "message.replied": "replies",
  "assignment.feedback": "replies",
  "post.reacted": "reactions",
  "comment.reacted": "reactions",
  "message.reacted": "reactions",
  "message.dm": "messages",
  "message.group": "messages",
  "assistant.handoff": "messages",
  "assistant.replied": "messages",
};

/** The filter chip a notification type shows under (besides 全部), or null. */
export function notificationFilterOf(type: string): Exclude<NotificationFilter, "all"> | null {
  if (FILTER_BY_TYPE[type]) return FILTER_BY_TYPE[type];
  if (NOTIFICATION_TYPES[type]?.category === "mentions") return "mentions";
  if (type.startsWith("event.")) return "events";
  return null;
}

/** The registered types under a filter (null for `all`: every type). */
export function notificationFilterTypes(filter: NotificationFilter): string[] | null {
  if (filter === "all") return null;
  return Object.keys(NOTIFICATION_TYPES).filter((t) => notificationFilterOf(t) === filter);
}
