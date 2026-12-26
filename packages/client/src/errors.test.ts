import { beforeEach, expect, test } from "bun:test";
import { i18n } from "@lingui/core";
import { ORPCError } from "@orpc/client";
import { ERROR_CODE_TEXT, ERROR_TEXT } from "@terminus/contract/errors";
// Source messages are uncompiled in tests (no catalog): compile them at runtime like the extracted English catalog would.
import { compileMessage, compileMessageOrThrow } from "@lingui/message-utils/compileMessage";
import { authErrorMessage, errorMessage, FIELD_LABELS, fieldErrors, localizeError } from "./errors";
import { uploadProblem } from "./uploads";

i18n.setMessagesCompiler(compileMessage);
beforeEach(() => i18n.loadAndActivate({ locale: "en", messages: {} }));

const api = (code: string, message: string, data?: unknown) => new ORPCError(code, { message, data });

test("a reason is shown in the active language, with its params; times as local dates", () => {
  expect(errorMessage(api("FORBIDDEN", "Comments are closed", { reason: "COMMENTS_CLOSED" }))).toBe("Comments are closed");
  expect(errorMessage(api("BAD_REQUEST", "At most 10 links", { reason: "TOO_MANY_SIDEBAR_LINKS", params: { max: 10 } }))).toBe("At most 10 links");
  expect(errorMessage(api("BAD_REQUEST", "x", { reason: "TOPIC_IN_USE_CHOOSE_TARGET", params: { count: 1 } }))).toBe("1 post uses this topic. Choose a topic to move them to first.");
  const date = errorMessage(api("FORBIDDEN", "x", { reason: "LESSON_LOCK_DRIP_DATE", params: { date: "2026-10-20T02:00:00.000Z" } }));
  expect(date).toStartWith("This lesson opens on October");
  expect(date).toContain("2026");
  expect(date).not.toContain("T02:00");
});

test("Chinese catalog: errorMessage translates reasons, params and codes", () => {
  i18n.loadAndActivate({
    locale: "zh-CN",
    messages: {
      "Comments are closed": "评论已关闭",
      "At most {max} links": "最多 {max} 个链接",
      "Please sign in first": "请先登录",
      "This lesson opens on {date}": "这节课将在 {date} 开放",
    },
  });
  expect(errorMessage(api("FORBIDDEN", "Comments are closed", { reason: "COMMENTS_CLOSED" }))).toBe("评论已关闭");
  expect(errorMessage(api("BAD_REQUEST", "At most 10 links", { reason: "TOO_MANY_SIDEBAR_LINKS", params: { max: 10 } }))).toBe("最多 10 个链接");
  expect(errorMessage(api("UNAUTHORIZED", "Sign in first"))).toBe("请先登录");
  expect(errorMessage(api("FORBIDDEN", "x", { reason: "LESSON_LOCK_DRIP_DATE", params: { date: "2026-10-20T02:00:00.000Z" } }))).toContain("2026年10月");
  // A Chinese message from the server passes through for people reading Chinese.
  expect(errorMessage(api("FORBIDDEN", "加入这个空间后才能报名"))).toBe("加入这个空间后才能报名");
});

test("validation errors: a summary naming the field, and per-field messages", () => {
  const issues = [
    { code: "too_small", origin: "string", minimum: 1, path: ["title"], message: "Too small" },
    { code: "invalid_format", format: "url", path: ["location", "url"], message: "Invalid URL" },
    { code: "too_big", origin: "string", maximum: 200, path: ["headline"], message: "Too big" },
    { code: "too_big", origin: "array", maximum: 5, path: ["topicIds"], message: "Too big" },
    { code: "invalid_format", format: "email", path: ["emails", 2], message: "Invalid email" },
  ];
  const error = api("BAD_REQUEST", "Input validation failed", { issues });
  expect(errorMessage(error)).toBe("Title: Can't be empty (4 more fields to fix)");
  expect(fieldErrors(error)).toEqual({
    title: "Can't be empty",
    "location.url": "Invalid link. Start it with https://",
    headline: "At most 200 characters",
    topicIds: "At most 5 items",
    "emails.2": "Invalid email address",
  });
  expect(errorMessage(api("BAD_REQUEST", "Input validation failed", { issues: issues.slice(0, 1) }))).toBe("Title: Can't be empty");
  expect(errorMessage(api("BAD_REQUEST", "Input validation failed", { issues: [{ code: "too_small", origin: "string", minimum: 3, path: ["unknownField"] }] }))).toBe("Check what you entered: At least 3 characters");
  // Ids that do not parse come from a mangled link, not from the form.
  expect(errorMessage(api("BAD_REQUEST", "Input validation failed", { issues: [{ code: "invalid_format", format: "uuid", path: ["postId"] }] }))).toBe("Invalid link, or the content no longer exists");
  expect(fieldErrors(api("NOT_FOUND", "Post not found"))).toEqual({});
});

test("no reason: codes and network failures have their own text, the API's words never show", () => {
  expect(errorMessage(api("FORBIDDEN", "加入这个空间后才能报名"))).toBe("You don't have permission to do this");
  expect(errorMessage(api("NOT_FOUND", "Something only in English"))).toBe("This content wasn't found. It may have been deleted.");
  expect(errorMessage(api("PENDING_APPROVAL", "Your request to join is waiting for approval"))).toBe("Your join request is waiting for review");
  expect(errorMessage(new TypeError("Failed to fetch"))).toBe("Couldn't connect. Check your network and try again.");
  expect(errorMessage(new Error("boom"), "Couldn't save")).toBe("Couldn't save");
  expect(errorMessage(new Error("boom"))).toBe("Something went wrong. Please try again later.");
});

test("localizeError puts the translated text into message once and keeps the API's words", () => {
  const error = localizeError(api("CONFLICT", "This post is already published", { reason: "POST_ALREADY_PUBLISHED" }));
  expect(error.message).toBe("This post is already published");
  expect((error as unknown as { apiMessage: string }).apiMessage).toBe("This post is already published");
  expect(localizeError(error).message).toBe("This post is already published");
});

test("sign-in errors", () => {
  expect(authErrorMessage({ code: "INVALID_OTP", message: "Invalid OTP" }, "x")).toBe("Incorrect code. Check it and try again.");
  expect(authErrorMessage({ code: "EMAIL_NOT_SENT", message: "x" }, "x")).toBe("Couldn't send the email. Please try again later.");
  expect(authErrorMessage({ status: 429, message: "Too many" }, "x")).toBe("Too many attempts. Please try again later.");
  expect(authErrorMessage({ code: "SOMETHING_NEW", message: "Something new" }, "Something went wrong, try again")).toBe("Something went wrong, try again");
});

test("field labels and upload problems follow the active language", () => {
  expect(FIELD_LABELS.title).toBe("Title");
  expect(uploadProblem("avatar", { contentType: "application/pdf", size: 10 })).toBe("Only JPEG, PNG, WebP or GIF images can be uploaded");
  expect(uploadProblem("post_attachment", { contentType: "application/pdf", size: 100 * 1024 * 1024 })).toBe("The file is too large (at most 25 MB)");
  expect(uploadProblem("avatar", { contentType: "image/png", size: 10 })).toBeNull();
  i18n.loadAndActivate({ locale: "zh-CN", messages: { Title: "标题", "The file is empty": "文件是空的" } });
  expect(FIELD_LABELS.title).toBe("标题");
  expect(uploadProblem("avatar", { contentType: "image/png", size: 0 })).toBe("文件是空的");
});

test("every reason and code has an English message that compiles", () => {
  const CJK = /[㐀-鿿]/;
  for (const [reason, { id }] of Object.entries({ ...ERROR_TEXT, ...ERROR_CODE_TEXT })) {
    expect({ reason, cjk: CJK.test(id) }).toEqual({ reason, cjk: false });
    expect(() => compileMessageOrThrow(id)).not.toThrow();
  }
});
