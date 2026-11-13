import { expect, test } from "bun:test";
import { ORPCError } from "@orpc/client";
import { ERROR_TEXT } from "@terminus/contract/errors";
import { authErrorMessage, errorMessage, fieldErrors, localizeError } from "./errors";

const api = (code: string, message: string, data?: unknown) => new ORPCError(code, { message, data });

test("a reason is shown in Chinese, with its params; times as local dates", () => {
  expect(errorMessage(api("FORBIDDEN", "Comments are closed", { reason: "COMMENTS_CLOSED" }))).toBe("评论已关闭");
  expect(errorMessage(api("BAD_REQUEST", "At most 10 links", { reason: "TOO_MANY_SIDEBAR_LINKS", params: { max: 10 } }))).toBe("最多 10 个链接");
  const date = errorMessage(api("FORBIDDEN", "x", { reason: "LESSON_LOCK_DRIP_DATE", params: { date: "2026-10-20T02:00:00.000Z" } }));
  expect(date).toContain("2026年10月");
  expect(date).not.toContain("T02:00");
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
  expect(errorMessage(error)).toBe("标题：不能为空（还有 4 处需要修改）");
  expect(fieldErrors(error)).toEqual({
    title: "不能为空",
    "location.url": "链接格式不正确，请以 https:// 开头",
    headline: "最多 200 个字",
    topicIds: "最多 5 项",
    "emails.2": "邮箱格式不正确",
  });
  // Ids that do not parse come from a mangled link, not from the form.
  expect(errorMessage(api("BAD_REQUEST", "Input validation failed", { issues: [{ code: "invalid_format", format: "uuid", path: ["postId"] }] }))).toBe("链接无效，或者内容已不存在");
  expect(fieldErrors(api("NOT_FOUND", "Post not found"))).toEqual({});
});

test("no reason: Chinese messages pass through, codes and network failures have their own text, English never shows", () => {
  expect(errorMessage(api("FORBIDDEN", "加入这个空间后才能报名"))).toBe("加入这个空间后才能报名");
  expect(errorMessage(api("NOT_FOUND", "Something only in English"))).toBe("找不到这个内容，可能已被删除");
  expect(errorMessage(api("PENDING_APPROVAL", "Your request to join is waiting for approval"))).toBe("你的入群申请正在等待审核");
  expect(errorMessage(new TypeError("Failed to fetch"))).toBe("网络连接失败，请检查网络后重试");
  expect(errorMessage(new Error("boom"), "保存失败")).toBe("保存失败");
});

test("localizeError puts the Chinese into message once and keeps the API's words", () => {
  const error = localizeError(api("CONFLICT", "This post is already published", { reason: "POST_ALREADY_PUBLISHED" }));
  expect(error.message).toBe("这篇帖子已经发布了");
  expect((error as unknown as { apiMessage: string }).apiMessage).toBe("This post is already published");
  expect(localizeError(error).message).toBe("这篇帖子已经发布了");
  expect(errorMessage(error)).toBe("这篇帖子已经发布了");
});

test("sign-in errors in Chinese", () => {
  expect(authErrorMessage({ code: "INVALID_OTP", message: "Invalid OTP" }, "x")).toBe("验证码不对，请检查后重试");
  expect(authErrorMessage({ status: 429, message: "Too many" }, "x")).toBe("操作太频繁，请稍后再试");
  expect(authErrorMessage({ code: "SOMETHING_NEW", message: "Something new" }, "出错了，请重试")).toBe("出错了，请重试");
});

test("every reason's text is Chinese", () => {
  for (const [reason, text] of Object.entries(ERROR_TEXT)) expect({ reason, chinese: /[一-鿿]/.test(text) }).toEqual({ reason, chinese: true });
});
