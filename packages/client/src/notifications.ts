import { i18n } from "@lingui/core";
import { NOTIFICATION_CATEGORY_INFO, NOTIFICATION_FILTER_LABELS, NOTIFICATION_FILTERS, notificationText } from "@terminus/contract/notification-types";
import { previewText } from "@terminus/contract/richtext";
import { formatDateTime } from "./format";
import { translatedLabels } from "./labels";

/**
 * Human-readable action for a notification type in the active language, shared by web and mobile (from the contract's
 * type registry). It follows the actor's name: "Ana commented on your post".
 */
export function notificationLabel(type: string, data?: Record<string, unknown>) {
  return i18n._(notificationText(type, data));
}

/** Formats an event notification's "{event} ({time})" in the viewer's language and zone when `startsAt` is stored. */
export function formatEventNotification(data: Record<string, unknown>): string | null {
  if (typeof data.startsAt !== "string") return null;
  const at = new Date(data.startsAt);
  if (Number.isNaN(at.getTime())) return null;
  // In the viewer's zone, like every other time they see; the zone's name says so.
  const time = formatDateTime(at, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  const event = typeof data.eventTitle === "string" && data.eventTitle ? data.eventTitle : i18n._(/* i18n */ { id: "Event", comment: "Title of an event that has none" });
  return i18n._(/* i18n */ { id: "{event} ({time})", comment: "An event's title, then when it starts", values: { event, time } });
}

/** Secondary detail line for a notification: space name, localized event time, fallback name, excerpt or subject. */
export function notificationDetail(data: Record<string, unknown>): string | null {
  const excerpt = typeof data.excerpt === "string" ? previewText(data.excerpt) : null;
  return [data.spaceName, formatEventNotification(data), data.name, excerpt, data.subject].find((v): v is string => typeof v === "string" && !!v) ?? null;
}

/** Notification center tabs (Inbox / Content / Mentions / Following / Moderation / All); Moderation is for admins and moderators. */
export const NOTIFICATION_TAB_LABELS = translatedLabels({
  inbox: /* i18n */ { id: "Inbox", comment: "Notification center tab" },
  content: /* i18n */ { id: "Content", comment: "Notification center tab: new posts" },
  mentions: /* i18n */ { id: "Mentions", comment: "Notification center tab" },
  following: /* i18n */ { id: "Following", comment: "Notification center tab: posts and members you follow" },
  moderation: /* i18n */ { id: "Moderation", comment: "Notification center tab" },
  all: /* i18n */ { id: "All", comment: "Notification center tab" },
});

/** Filter chips in display order (All / Mentions / Comments / Replies / Likes / Events / Messages), with their labels (translated when read). */
export const NOTIFICATION_FILTER_CHIPS = NOTIFICATION_FILTERS.map((key) => ({
  key,
  get label() {
    return i18n._(NOTIFICATION_FILTER_LABELS[key]);
  },
}));

type CategoryKey = keyof typeof NOTIFICATION_CATEGORY_INFO;

/** Preference-matrix rows (translated when read). */
export const NOTIFICATION_CATEGORY_LABELS = Object.fromEntries(
  Object.entries(NOTIFICATION_CATEGORY_INFO).map(([k, v]) => [
    k,
    {
      get label() {
        return i18n._(v.label);
      },
      get description() {
        return i18n._(v.description);
      },
    },
  ]),
) as Record<CategoryKey, { readonly label: string; readonly description: string }>;

/** Preference-matrix channels (translated when read). */
export const NOTIFICATION_CHANNEL_LABELS = translatedLabels({
  inApp: /* i18n */ { id: "In-app", comment: "Notification channel" },
  email: /* i18n */ { id: "Email", comment: "Notification channel" },
  push: /* i18n */ { id: "Push", comment: "Notification channel" },
});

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
