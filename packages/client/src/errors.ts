import { ERROR_CODE_TEXT, errorText, isErrorReason, type ErrorParams } from "@terminus/contract/errors";

/**
 * API errors in Chinese for the apps. The API answers in English (for API and MCP consumers) and adds a stable
 * `reason` with `params`; these turn that, a form's validation issues, or the error code into the text people see.
 * `createClient` applies `errorMessage` to every error it throws, so `error.message` is already Chinese in the apps
 * (the API's own words stay in `error.apiMessage`).
 */

/** A zod issue as the API sends it (`data.issues` of an "Input validation failed" error). */
type Issue = {
  code?: string;
  path?: (string | number)[];
  message?: string;
  origin?: string;
  format?: string;
  minimum?: number | bigint;
  maximum?: number | bigint;
  divisor?: number;
  expected?: string;
};

type ApiErrorLike = {
  code?: string;
  status?: number;
  message?: string;
  data?: { reason?: unknown; params?: ErrorParams; issues?: Issue[] } | null;
};

const GENERIC = "出了点问题，请稍后再试。";
const OFFLINE = "网络连接失败，请检查网络后重试";

const hasChinese = (s: string) => /[㐀-鿿]/.test(s);
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const timeFormat = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });
/** Params that are times (ISO strings) are written as local dates; the rest as they are. */
const formatParam = (_key: string, value: string | number) => (typeof value === "string" && ISO_TIME.test(value) ? timeFormat.format(new Date(value)) : String(value));

/** Names of the fields the API checks, as forms call them. */
export const FIELD_LABELS: Record<string, string> = {
  title: "标题",
  name: "名称",
  displayName: "名字",
  handle: "用户名",
  body: "内容",
  text: "内容",
  description: "简介",
  headline: "一句话介绍",
  bio: "个人简介",
  email: "邮箱",
  emails: "邮箱",
  url: "链接",
  link: "链接",
  slug: "链接",
  coverUrl: "封面",
  avatarUrl: "头像",
  logoUrl: "标志",
  imageUrl: "图片",
  recordingUrl: "回放链接",
  startsAt: "开始时间",
  endsAt: "结束时间",
  publishAt: "发布时间",
  publishedAt: "发布时间",
  dueAt: "截止时间",
  dripAt: "解锁日期",
  timezone: "时区",
  capacity: "名额",
  seats: "名额",
  location: "地点",
  address: "地址",
  subject: "标题",
  message: "消息",
  note: "备注",
  reason: "理由",
  question: "问题",
  prompt: "问题",
  questions: "问题",
  answers: "回答",
  answer: "回答",
  options: "选项",
  label: "名称",
  emoji: "图标",
  color: "颜色",
  points: "积分",
  level: "等级",
  minLevel: "等级",
  days: "天数",
  weeks: "周数",
  offsetMinutes: "提醒时间",
  blockedWords: "违禁词",
  welcomeDm: "欢迎私信",
  systemPrompt: "系统提示词",
  model: "模型",
  suggestedQuestions: "推荐问题",
  capabilities: "能力",
  rules: "社区规则",
  brandColor: "品牌色",
};

/** One validation issue in Chinese, without the field's name: "不能为空", "最多 200 个字". */
export function issueText(issue: Issue): string {
  const min = Number(issue.minimum);
  const max = Number(issue.maximum);
  const many = issue.origin === "array" || issue.origin === "set";
  const numeric = issue.origin === "number" || issue.origin === "int" || issue.origin === "bigint";
  switch (issue.code) {
    case "too_small":
      if (many) return `至少选择 ${min} 项`;
      if (numeric) return `不能小于 ${min}`;
      if (issue.origin === "date") return "时间太早了";
      return min <= 1 ? "不能为空" : `至少 ${min} 个字`;
    case "too_big":
      if (many) return `最多 ${max} 项`;
      if (numeric) return `不能大于 ${max}`;
      if (issue.origin === "date") return "时间太晚了";
      return `最多 ${max} 个字`;
    case "invalid_format":
      if (issue.format === "email") return "邮箱格式不正确";
      if (issue.format === "url") return "链接格式不正确，请以 https:// 开头";
      if (issue.format === "datetime" || issue.format === "date" || issue.format === "time") return "时间格式不正确";
      if (issue.format === "uuid" || issue.format === "guid") return "链接无效";
      return "格式不正确";
    case "invalid_type":
      return /received undefined|received null/.test(issue.message ?? "") ? "必填" : "格式不正确";
    case "invalid_value":
      return "请从选项中选择";
    case "not_multiple_of":
      return `必须是 ${issue.divisor} 的倍数`;
    case "unrecognized_keys":
      return "包含无法识别的内容";
    default:
      return issue.message && hasChinese(issue.message) ? issue.message : "格式不正确";
  }
}

const fieldKey = (path: Issue["path"]) => (path ?? []).join(".");
/** The label of the deepest named segment of a path ("location.url" → 链接); null when there is none. */
function fieldLabel(path: Issue["path"]) {
  for (const segment of [...(path ?? [])].reverse()) if (typeof segment === "string" && FIELD_LABELS[segment]) return FIELD_LABELS[segment];
  return null;
}

const issuesOf = (error: unknown) => {
  const e = error as ApiErrorLike | null;
  const issues = e?.code === "BAD_REQUEST" ? e.data?.issues : undefined;
  return Array.isArray(issues) ? issues : null;
};

/**
 * A form's validation problems per field, in Chinese: `{ title: "不能为空", "location.url": "链接格式不正确…" }`
 * (keys are the input's paths joined by "."). Empty when the error is not a validation error.
 */
export function fieldErrors(error: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of issuesOf(error) ?? []) out[fieldKey(issue.path)] ??= issueText(issue);
  return out;
}

function validationMessage(issues: Issue[]) {
  const [first] = issues;
  if (!first) return ERROR_CODE_TEXT.BAD_REQUEST!;
  // Only ids failed to parse: a mangled link, not something the person typed.
  if (issues.every((i) => i.format === "uuid" || i.format === "guid")) return "链接无效，或者内容已不存在";
  const label = fieldLabel(first.path);
  const text = `${label ? `${label}：` : "请检查填写的内容："}${issueText(first)}`;
  return issues.length > 1 ? `${text}（还有 ${issues.length - 1} 处需要修改）` : text;
}

/** What to show for an error from the API (or from fetching it), in Chinese. */
export function errorMessage(error: unknown, fallback = GENERIC): string {
  if (!error) return fallback;
  const e = error as ApiErrorLike & { apiMessage?: string };
  const reason = e.data?.reason;
  if (isErrorReason(reason)) return errorText(reason, e.data?.params ?? {}, formatParam);
  const issues = issuesOf(error);
  if (issues) return validationMessage(issues);
  const message = e.apiMessage ?? e.message ?? "";
  if (message && hasChinese(message)) return message;
  if (e.code && ERROR_CODE_TEXT[e.code]) return ERROR_CODE_TEXT[e.code]!;
  if (error instanceof TypeError || /failed to fetch|network request failed|fetch failed|load failed|networkerror/i.test(message)) return OFFLINE;
  return fallback;
}

/** Puts the Chinese text into `error.message` (once), keeping the API's English in `apiMessage`. */
export function localizeError<T>(error: T): T {
  if (error && typeof error === "object" && error instanceof Error && !("apiMessage" in error)) {
    const zh = errorMessage(error);
    Object.defineProperty(error, "apiMessage", { value: error.message, enumerable: false });
    Object.defineProperty(error, "message", { value: zh, writable: true, configurable: true });
  }
  return error;
}

/** Better Auth answers in English: the sign-in and sign-up errors people can run into, in Chinese. */
const AUTH_ERRORS: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "邮箱或密码不对",
  INVALID_EMAIL: "邮箱格式不对",
  PASSWORD_TOO_SHORT: "密码至少 8 位",
  PASSWORD_TOO_LONG: "密码太长了",
  USER_ALREADY_EXISTS: "这个邮箱已经注册过，直接登录吧",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "这个邮箱已经注册过，直接登录吧",
  INVALID_OTP: "验证码不对，请检查后重试",
  OTP_EXPIRED: "验证码已过期，请重新发送",
  TOO_MANY_ATTEMPTS: "尝试次数太多，请重新发送验证码",
  INVALID_TOKEN: "链接无效或已过期，请重新获取",
  EMAIL_REMOVED: "这个邮箱已被移出社区，不能再注册",
  INVITE_ONLY: "这个社区仅限受邀加入，请通过邀请链接注册",
  EMAIL_NOT_SENT: "邮件发送失败，请稍后再试",
};

/** A sign-in or sign-up error (Better Auth's `{ code, status, message }`) in Chinese. */
export function authErrorMessage(error: { code?: string; status?: number; message?: string }, fallback: string) {
  if (error.status === 429) return "操作太频繁，请稍后再试";
  if (error.code && AUTH_ERRORS[error.code]) return AUTH_ERRORS[error.code]!;
  return errorMessage({ code: error.code, message: error.message }, fallback);
}
