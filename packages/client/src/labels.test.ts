import { beforeEach, expect, test } from "bun:test";
import { i18n } from "@lingui/core";
// Source messages are uncompiled in tests (no catalog): compile them at runtime like the extracted English catalog would.
import { compileMessage } from "@lingui/message-utils/compileMessage";
import { DM_RESTRICTION_TEXT } from "./chat";
import { ADMISSION_LABELS, runDates, seatsText } from "./course-runs";
import { courseLockText } from "./courses";
import { formatFieldValue, onlineLabel } from "./members";
import { NOTIFICATION_CATEGORY_LABELS, NOTIFICATION_FILTER_CHIPS, NOTIFICATION_TAB_LABELS, notificationDetail, notificationLabel } from "./notifications";
import { levelTitle, levelUnlockText, POST_SORTS } from "./posts";

i18n.setMessagesCompiler(compileMessage);
beforeEach(() => i18n.loadAndActivate({ locale: "en", messages: {} }));

test("label tables are read in the active language", () => {
  expect(ADMISSION_LABELS.open).toBe("Open enrollment");
  expect(Object.entries(POST_SORTS)[0]).toEqual(["latest", "Latest"]);
  expect({ ...NOTIFICATION_TAB_LABELS }.inbox).toBe("Inbox");
  expect(NOTIFICATION_FILTER_CHIPS.map((c) => c.label)).toEqual(["All", "Mentions", "Comments", "Replies", "Likes", "Events", "Messages"]);
  expect(NOTIFICATION_CATEGORY_LABELS.activity).toMatchObject({ label: "Activity", description: "Likes, comments and replies" });
  expect(DM_RESTRICTION_TEXT.their_dms_off).toBe("They turned off direct messages");

  i18n.loadAndActivate({ locale: "zh-CN", messages: { "Open enrollment": "开放报名", All: "全部", Activity: "新动态", "commented on your post": "评论了你的帖子" } });
  expect(ADMISSION_LABELS.open).toBe("开放报名");
  expect(NOTIFICATION_FILTER_CHIPS[0]!.label).toBe("全部");
  expect(NOTIFICATION_CATEGORY_LABELS.activity.label).toBe("新动态");
  expect(notificationLabel("post.commented")).toBe("评论了你的帖子");
});

test("notification labels follow the actor's name; unknown types show as they are", () => {
  expect(notificationLabel("post.commented")).toBe("commented on your post");
  expect(notificationLabel("post.commented", { firstReply: true })).toBe("replied to your first post");
  expect(notificationLabel("module.unknown")).toBe("module.unknown");
});

test("counts, levels and dates are whole messages", () => {
  expect(seatsText({ capacity: 30, enrolledCount: 29, waitlistCount: 0, full: false })).toBe("1 seat left");
  expect(seatsText({ capacity: 30, enrolledCount: 30, waitlistCount: 3, full: true })).toBe("Full · 3 on the waitlist");
  expect(seatsText({ capacity: null, enrolledCount: 12, waitlistCount: 0, full: false })).toBe("12 students");
  expect(levelUnlockText(3)).toBe("Unlocks at level 3");
  // A default name arrives in the viewer's language, whichever that is; only an admin's own name is added.
  expect(levelTitle({ level: 3, name: "Niveau 3", renamed: false })).toBe("Level 3");
  expect(levelTitle({ level: 3, name: "Regular", renamed: true })).toBe("Level 3 · Regular");
  expect(courseLockText({ kind: "time", requiredDays: 7, days: 6 } as never)).toEqual({ title: "Unlocks 7 days after joining", reason: "You joined 6 days ago. 1 day to go." });
  expect(courseLockText({ kind: "sequential", lessonTitle: "Intro" } as never).reason).toBe('This course goes in order. It unlocks after you finish "Intro".');
  expect(runDates({ startsAt: new Date(2026, 9, 20), endsAt: new Date(2026, 10, 18) })).toBe("Oct 20 – Nov 17");
  const now = new Date(2026, 0, 10, 12).getTime();
  expect(onlineLabel({ status: "offline", lastSeenAt: new Date(now - 3 * 3_600_000) }, now)).toBe("Last seen 3 hours ago");
  expect(onlineLabel({ status: "idle", lastSeenAt: null }, now)).toBe("Away");
  expect(formatFieldValue(["a", "b", "c"])).toBe("a, b, c");
  i18n.loadAndActivate({ locale: "zh-CN", messages: {} });
  // ICU versions differ: newer CLDR joins two Chinese items with 和, older data (CI's Linux Bun) with 、.
  expect(formatFieldValue(["a", "b"])).toBe(new Intl.ListFormat("zh-CN", { type: "conjunction", style: "narrow" }).format(["a", "b"]));
  expect(["a和b", "a、b"]).toContain(formatFieldValue(["a", "b"]));
});

test("a notification's detail never shows the marker stored for a picture", () => {
  expect(notificationDetail({ excerpt: "[Image]\nSee the chart" })).toBe("See the chart");
  expect(notificationDetail({ excerpt: "[Image]", subject: "Receipts" })).toBe("Receipts");
});
