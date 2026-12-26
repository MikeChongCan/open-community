import { expect, test } from "bun:test";
import { FIRST_REPLY_LABEL, NOTIFICATION_CATEGORY_INFO, NOTIFICATION_FILTER_LABELS, NOTIFICATION_TYPES, notificationText, notificationTypeInfo } from "./notification-types";

const CJK = /[㐀-鿿]/;

test("every notification type has an English label descriptor", () => {
  for (const [type, info] of Object.entries(NOTIFICATION_TYPES)) {
    expect(info.label.id.trim()).toBeTruthy();
    expect(CJK.test(info.label.id)).toBe(false);
    expect(notificationText(type)).toBe(info.label);
    expect(notificationTypeInfo(type).label).toBe(info.label);
  }
  expect(notificationText("module.unknown")).toEqual({ id: "module.unknown" });
  expect(notificationTypeInfo("module.unknown")).toEqual({ category: "activity", label: { id: "module.unknown" }, mandatory: false });
  expect(notificationText("post.commented", { firstReply: true })).toBe(FIRST_REPLY_LABEL);
  expect(FIRST_REPLY_LABEL.id).toBe("replied to your first post");
});

test("category and filter labels are English descriptors", () => {
  for (const info of Object.values(NOTIFICATION_CATEGORY_INFO)) {
    expect(CJK.test(info.label.id) || CJK.test(info.description.id)).toBe(false);
  }
  for (const label of Object.values(NOTIFICATION_FILTER_LABELS)) expect(CJK.test(label.id)).toBe(false);
});
