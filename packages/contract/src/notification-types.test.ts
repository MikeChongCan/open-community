import { expect, test } from "bun:test";
import { NOTIFICATION_TYPES, notificationText } from "./notification-types";

test("every notification type has an English label", () => {
  for (const [type, info] of Object.entries(NOTIFICATION_TYPES)) {
    expect(info.labelEn.trim()).toBeTruthy();
    expect(notificationText(type, undefined, "en")).toBe(info.labelEn);
  }
  expect(notificationText("module.unknown", undefined, "en")).toBe("module.unknown");
  expect(notificationText("post.commented", { firstReply: true }, "en")).toBe("replied to your first post");
});
