import type { MessageDescriptor } from "@lingui/core";

/**
 * Every notification type the core emits, with its category (a row of the preference matrix and a tab of the
 * notification center) and whether members can turn it off. Shared by the server (preferences, delivery,
 * email text) and the apps (labels, tabs).
 *
 * Mandatory types are system notifications: moderation and join decisions, access changes (course grants and dripped
 * sections opening included), course reminders (due assignments, an instructor's nudge) and certificates, followed posts and members, event invitations,
 * confirmations, changes and reminders, and payments. They always reach the in-app inbox and email; only their push can be muted.
 *
 * Labels are Lingui descriptors (the id is the English source text); callers translate them with their own `i18n`.
 */

export const NOTIFICATION_CATEGORIES = ["activity", "mentions", "messages", "new_posts", "following", "moderation", "system"] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const NOTIFICATION_CHANNELS = ["inApp", "email", "push"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];
export type NotificationChannels = Record<NotificationChannel, boolean>;

type CategoryInfo = {
  label: MessageDescriptor;
  description: MessageDescriptor;
  /** Every type in it is mandatory (in-app and email cannot be turned off). */
  mandatory: boolean;
  /** Shown only to admins and moderators (their review queues). */
  staffOnly: boolean;
  /** Used until the member (or an admin's community default) says otherwise. */
  defaults: NotificationChannels;
};

const on = (inApp: boolean, email: boolean, push: boolean): NotificationChannels => ({ inApp, email, push });

export const NOTIFICATION_CATEGORY_INFO: Record<NotificationCategory, CategoryInfo> = {
  activity: {
    label: /* i18n */ { id: "Activity", comment: "Notification category" },
    description: /* i18n */ { id: "Likes, comments and replies" },
    mandatory: false,
    staffOnly: false,
    defaults: on(true, false, true),
  },
  mentions: {
    label: /* i18n */ { id: "Mentions", comment: "Notification category" },
    description: /* i18n */ { id: "Someone @mentions you, or notifies everyone in a chat" },
    mandatory: false,
    staffOnly: false,
    defaults: on(true, true, true),
  },
  messages: {
    label: /* i18n */ { id: "Direct messages", comment: "Notification category" },
    description: /* i18n */ { id: "Direct messages, group messages and threads you're in" },
    mandatory: false,
    staffOnly: false,
    defaults: on(true, false, true),
  },
  new_posts: {
    label: /* i18n */ { id: "New posts", comment: "Notification category" },
    description: /* i18n */ { id: "Set per space" },
    mandatory: false,
    staffOnly: false,
    defaults: on(true, false, false),
  },
  following: {
    label: /* i18n */ { id: "Following", comment: "Notification category: posts and members you follow" },
    description: /* i18n */ { id: "New comments on posts you follow and new posts from members you follow (unfollow to stop)" },
    mandatory: true,
    staffOnly: false,
    defaults: on(true, true, true),
  },
  moderation: {
    label: /* i18n */ { id: "Moderation", comment: "Notification category" },
    description: /* i18n */ { id: "Join requests, reports and content awaiting review" },
    mandatory: false,
    staffOnly: true,
    defaults: on(true, true, false),
  },
  system: {
    label: /* i18n */ { id: "System notifications", comment: "Notification category" },
    description: /* i18n */ {
      id: "Moderation results, join decisions, access changes, course reminders and certificates, event invitations, confirmations and reminders, and payments",
    },
    mandatory: true,
    staffOnly: false,
    defaults: on(true, true, true),
  },
};

type TypeInfo = { category: NotificationCategory; label: MessageDescriptor };

export const NOTIFICATION_TYPES: Record<string, TypeInfo> = {
  "post.commented": { category: "activity", label: /* i18n */ { id: "commented on your post", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "comment.replied": { category: "activity", label: /* i18n */ { id: "replied to your comment", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "post.reacted": { category: "activity", label: /* i18n */ { id: "reacted to your post", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "comment.reacted": { category: "activity", label: /* i18n */ { id: "reacted to your comment", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "message.reacted": { category: "activity", label: /* i18n */ { id: "reacted to your message", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "level.up": { category: "activity", label: /* i18n */ { id: "helped you level up with a like", comment: "Follows the name of the member whose like leveled you up" } },
  "poll.closed": { category: "activity", label: /* i18n */ { id: "says your poll has closed", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "assignment.submitted": { category: "activity", label: /* i18n */ { id: "submitted an assignment", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "assignment.feedback": { category: "activity", label: /* i18n */ { id: "replied to your assignment", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "assignment.feedback_drafted": {
    category: "activity",
    label: /* i18n */ { id: "drafted assignment feedback for your approval", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" },
  },
  "quiz.failed": { category: "activity", label: /* i18n */ { id: "did not pass the quiz", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "post.mentioned": { category: "mentions", label: /* i18n */ { id: "mentioned you in a post", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "comment.mentioned": { category: "mentions", label: /* i18n */ { id: "mentioned you in a comment", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "message.mentioned": { category: "mentions", label: /* i18n */ { id: "mentioned you in a chat", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "message.group_mentioned": { category: "mentions", label: /* i18n */ { id: "mentioned everyone in a chat", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "message.dm": { category: "messages", label: /* i18n */ { id: "sent you a direct message", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "message.group": { category: "messages", label: /* i18n */ { id: "sent a group message", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "message.replied": { category: "messages", label: /* i18n */ { id: "replied to a thread you joined", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "post.published": { category: "new_posts", label: /* i18n */ { id: "published a new post", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "post.followed_commented": { category: "following", label: /* i18n */ { id: "commented on a post you follow", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "member.posted": { category: "following", label: /* i18n */ { id: "published a new post (you follow them)", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "join.requested": { category: "moderation", label: /* i18n */ { id: "requested to join the community", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "space.join_requested": { category: "moderation", label: /* i18n */ { id: "requested to join a private space", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "report.created": { category: "moderation", label: /* i18n */ { id: "submitted a report", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "review.pending": { category: "moderation", label: /* i18n */ { id: "has content awaiting review", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "moderation.suggested": { category: "moderation", label: /* i18n */ { id: "submitted a moderation suggestion", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  // Admins hear about each paid course order (the buyer is the actor).
  "course.purchased": { category: "moderation", label: /* i18n */ { id: "purchased a course", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "group.purchased": { category: "moderation", label: /* i18n */ { id: "bought access to a group", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "subscription.started": { category: "moderation", label: /* i18n */ { id: "started a subscription", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  // A payment that granted nothing yet (banned buyer, no email, the course or group gone, a wrong price).
  "order.needs_review": { category: "moderation", label: /* i18n */ { id: "paid for an order that needs your review", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  // A deleted member's subscription is still charging: Stripe refused the cancel, an admin must do it there.
  "subscription.cancel_failed": {
    category: "moderation",
    label: /* i18n */ { id: "Could not cancel the subscription of a deleted member; cancel it in Stripe", comment: "Admin notification; the Stripe subscription id and link follow" },
  },
  // Nothing was attempted (matched by email alone, or made in the other Stripe mode): first check who pays.
  "subscription.review_after_deletion": {
    category: "moderation",
    label: /* i18n */ { id: "A deleted member still has a subscription that may be someone else's; check who pays for it in Stripe", comment: "Admin notification; the Stripe subscription id and link follow" },
  },
  // Agents (#17): approval cards for agent DMs, and assistant ("Ask") conversations handed to a person.
  "agent.dm_requested": {
    category: "moderation",
    label: /* i18n */ { id: "wants to send a message and needs your approval", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" },
  },
  "assistant.handoff": { category: "messages", label: /* i18n */ { id: "requested a human response", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "assistant.replied": { category: "messages", label: /* i18n */ { id: "replied to your assistant conversation", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "join.approved": { category: "system", label: /* i18n */ { id: "approved your community request", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "join.rejected": { category: "system", label: /* i18n */ { id: "declined your community request", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "space.join_approved": { category: "system", label: /* i18n */ { id: "approved your space request", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "space.join_rejected": { category: "system", label: /* i18n */ { id: "declined your space request", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "space.added": { category: "system", label: /* i18n */ { id: "added you to a space", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "access.granted": { category: "system", label: /* i18n */ { id: "added you to an access group", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "access.revoked": {
    category: "system",
    label: /* i18n */ { id: "changed your access groups and removed some space access", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" },
  },
  "review.approved": { category: "system", label: /* i18n */ { id: "approved your content", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "review.rejected": { category: "system", label: /* i18n */ { id: "did not approve your content", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "moderation.warned": { category: "system", label: /* i18n */ { id: "sent you a warning", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "post.authorChanged": { category: "system", label: /* i18n */ { id: "made you the author of a post", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "profile.field_requested": { category: "system", label: /* i18n */ { id: "asked you to complete your profile", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  // The community's voice (its first admin) tells a member their subscription's access ended.
  "subscription.access_ended": {
    category: "system",
    label: /* i18n */ { id: "let you know your subscription ended, so its access was removed", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" },
  },
  "course.granted": { category: "system", label: /* i18n */ { id: "gave you access to a course", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "course.section_unlocked": { category: "system", label: /* i18n */ { id: "opened a new course section", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "course.certificate_issued": { category: "system", label: /* i18n */ { id: "issued your course certificate", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "course.nudge": { category: "system", label: /* i18n */ { id: "reminded you to continue your course", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "assignment.due_soon": { category: "system", label: /* i18n */ { id: "assigned work due within 24 hours", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  // Cohorts: places in a run are access changes (system); applications and agent summaries go to those who teach.
  "course_run.enrolled": { category: "system", label: /* i18n */ { id: "enrolled you in a course run", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "course_run.waitlisted": {
    category: "system",
    label: /* i18n */ { id: "says the course run is full and you are on the waitlist", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" },
  },
  "course_run.promoted": {
    category: "system",
    label: /* i18n */ { id: "moved you from the waitlist into the course run", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" },
  },
  "course_run.approved": { category: "system", label: /* i18n */ { id: "approved your course run application", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "course_run.rejected": { category: "system", label: /* i18n */ { id: "declined your course run application", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "course_run.removed": { category: "system", label: /* i18n */ { id: "removed you from a course run", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "course_run.applied": { category: "activity", label: /* i18n */ { id: "applied to a course run", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "course_run.summary_suggested": {
    category: "activity",
    label: /* i18n */ { id: "prepared a summary of learner reflections", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" },
  },
  "course_run.recap": { category: "activity", label: /* i18n */ { id: "published a recap in the course discussion", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  // Events: invitations, confirmations, changes and reminders are system notifications.
  "event.invited": { category: "system", label: /* i18n */ { id: "invited you to an event", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "event.confirmed": { category: "system", label: /* i18n */ { id: "confirmed your event registration", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "event.promoted": { category: "system", label: /* i18n */ { id: "moved you from the waitlist into the event", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "event.updated": { category: "system", label: /* i18n */ { id: "changed the time or location of your event", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "event.canceled": { category: "system", label: /* i18n */ { id: "canceled your event", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  "live.started": { category: "activity", label: /* i18n */ { id: "went live", comment: "Follows the host's name, e.g. \"Ana went live\"; an event's live room just started" } },
  "event.reminder": { category: "system", label: /* i18n */ { id: "sent an event reminder", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" } },
  // Reserved for paid tiers: receipts are system notifications.
  "purchase.completed": { category: "system", label: /* i18n */ { id: "Your purchase is complete", comment: "Notification to the buyer; the course or group name follows" } },
  "payment.succeeded": { category: "system", label: /* i18n */ { id: "payment succeeded", comment: "Notification text about a payment; it may follow a name" } },
  "payment.failed": { category: "system", label: /* i18n */ { id: "payment failed", comment: "Notification text about a payment; it may follow a name" } },
};

/** Key moment 3 (design v0.4): the first reply on a member's first post (`post.commented` with `data.firstReply`). */
export const FIRST_REPLY_LABEL: MessageDescriptor = /* i18n */ { id: "replied to your first post", comment: "Follows the actor's name, e.g. \"Ana commented on your post\"" };

/** The label for one notification: its type's, or the first-reply copy. Unknown types (from modules) are their type. */
export const notificationText = (type: string, data?: Record<string, unknown>): MessageDescriptor =>
  data?.firstReply ? FIRST_REPLY_LABEL : (NOTIFICATION_TYPES[type]?.label ?? { id: type });

/** A type's category, label and whether it can be turned off. Unknown types (from modules) are optional activity. */
export function notificationTypeInfo(type: string): { category: NotificationCategory; label: MessageDescriptor; mandatory: boolean } {
  const info: TypeInfo = NOTIFICATION_TYPES[type] ?? { category: "activity", label: { id: type } };
  return { category: info.category, label: info.label, mandatory: NOTIFICATION_CATEGORY_INFO[info.category].mandatory };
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
 * Notification-center filter chips (All / Mentions / Comments / Replies / Likes / Events / Messages), finer than the
 * preference categories: each type belongs to at most one filter; the rest (system, moderation, new posts…) show
 * under All only.
 */
export const NOTIFICATION_FILTERS = ["all", "mentions", "comments", "replies", "reactions", "events", "messages"] as const;
export type NotificationFilter = (typeof NOTIFICATION_FILTERS)[number];

export const NOTIFICATION_FILTER_LABELS: Record<NotificationFilter, MessageDescriptor> = {
  all: /* i18n */ { id: "All", comment: "Notification filter chip" },
  mentions: /* i18n */ { id: "Mentions", comment: "Notification filter chip" },
  comments: /* i18n */ { id: "Comments", comment: "Notification filter chip" },
  replies: /* i18n */ { id: "Replies", comment: "Notification filter chip" },
  reactions: /* i18n */ { id: "Likes", comment: "Notification filter chip: likes and other reactions" },
  events: /* i18n */ { id: "Events", comment: "Notification filter chip" },
  messages: /* i18n */ { id: "Messages", comment: "Notification filter chip: direct messages" },
};

const FILTER_BY_TYPE: Record<string, Exclude<NotificationFilter, "all">> = {
  "post.commented": "comments",
  "post.followed_commented": "comments",
  "live.started": "events",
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

/** The filter chip a notification type shows under (besides All), or null. */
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
