import { i18n, type MessageDescriptor } from "@lingui/core";
import { ERROR_CODE_TEXT, ERROR_TEXT, errorDescriptor, isErrorReason, type ErrorParams } from "@terminus/contract/errors";
import { currentLocale, formatFull } from "./format";
import { translatedLabels } from "./labels";

/**
 * API errors in the active language for the apps. The API answers in English (for API and MCP consumers) and adds a
 * stable `reason` with `params`; these turn that, a form's validation issues, or the error code into the text people
 * see. `createClient` applies `errorMessage` to every error it throws, so `error.message` is already translated in the
 * apps (the API's own words stay in `error.apiMessage`).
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

const GENERIC: MessageDescriptor = /* i18n */ { id: "Something went wrong. Please try again later." };
const OFFLINE: MessageDescriptor = /* i18n */ { id: "Couldn't connect. Check your network and try again." };

const hasChinese = (s: string) => /[㐀-鿿]/.test(s);
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
/** Params that are times (ISO strings) are written as local dates in the active language; the rest as they are. */
const formatParam = (_key: string, value: string | number) => (typeof value === "string" && ISO_TIME.test(value) ? formatFull(new Date(value)) : value);

/** Names of the fields the API checks, as forms call them (translated when read). */
export const FIELD_LABELS: Record<string, string> = translatedLabels({
  title: /* i18n */ { id: "Title", comment: "Form field name" },
  name: /* i18n */ { id: "Name", comment: "Form field name" },
  displayName: /* i18n */ { id: "Display name", comment: "Form field name" },
  handle: /* i18n */ { id: "Username", comment: "Form field name" },
  body: /* i18n */ { id: "Content", comment: "Form field name" },
  text: /* i18n */ { id: "Content", comment: "Form field name" },
  description: /* i18n */ { id: "Description", comment: "Form field name" },
  headline: /* i18n */ { id: "Headline", comment: "Form field name: a one-line introduction" },
  bio: /* i18n */ { id: "Bio", comment: "Form field name" },
  email: /* i18n */ { id: "Email", comment: "Form field name" },
  emails: /* i18n */ { id: "Email", comment: "Form field name" },
  url: /* i18n */ { id: "Link", comment: "Form field name" },
  link: /* i18n */ { id: "Link", comment: "Form field name" },
  slug: /* i18n */ { id: "Link", comment: "Form field name" },
  coverUrl: /* i18n */ { id: "Cover", comment: "Form field name: cover image" },
  avatarUrl: /* i18n */ { id: "Avatar", comment: "Form field name" },
  logoUrl: /* i18n */ { id: "Logo", comment: "Form field name" },
  imageUrl: /* i18n */ { id: "Image", comment: "Form field name" },
  recordingUrl: /* i18n */ { id: "Recording link", comment: "Form field name" },
  startsAt: /* i18n */ { id: "Start time", comment: "Form field name" },
  endsAt: /* i18n */ { id: "End time", comment: "Form field name" },
  publishAt: /* i18n */ { id: "Publish time", comment: "Form field name" },
  publishedAt: /* i18n */ { id: "Publish time", comment: "Form field name" },
  dueAt: /* i18n */ { id: "Deadline", comment: "Form field name" },
  dripAt: /* i18n */ { id: "Unlock date", comment: "Form field name" },
  timezone: /* i18n */ { id: "Time zone", comment: "Form field name" },
  capacity: /* i18n */ { id: "Seats", comment: "Form field name: how many people can join" },
  seats: /* i18n */ { id: "Seats", comment: "Form field name: how many people can join" },
  location: /* i18n */ { id: "Location", comment: "Form field name" },
  address: /* i18n */ { id: "Address", comment: "Form field name" },
  subject: /* i18n */ { id: "Subject", comment: "Form field name: an email or reminder subject" },
  message: /* i18n */ { id: "Message", comment: "Form field name" },
  note: /* i18n */ { id: "Note", comment: "Form field name" },
  reason: /* i18n */ { id: "Reason", comment: "Form field name" },
  question: /* i18n */ { id: "Question", comment: "Form field name" },
  prompt: /* i18n */ { id: "Question", comment: "Form field name" },
  questions: /* i18n */ { id: "Questions", comment: "Form field name" },
  answers: /* i18n */ { id: "Answers", comment: "Form field name" },
  answer: /* i18n */ { id: "Answer", comment: "Form field name" },
  options: /* i18n */ { id: "Options", comment: "Form field name" },
  label: /* i18n */ { id: "Name", comment: "Form field name" },
  emoji: /* i18n */ { id: "Icon", comment: "Form field name" },
  color: /* i18n */ { id: "Color", comment: "Form field name" },
  points: /* i18n */ { id: "Points", comment: "Form field name" },
  level: /* i18n */ { id: "Level", comment: "Form field name" },
  minLevel: /* i18n */ { id: "Level", comment: "Form field name" },
  days: /* i18n */ { id: "Days", comment: "Form field name" },
  weeks: /* i18n */ { id: "Weeks", comment: "Form field name" },
  offsetMinutes: /* i18n */ { id: "Reminder time", comment: "Form field name" },
  blockedWords: /* i18n */ { id: "Blocked words", comment: "Form field name" },
  welcomeDm: /* i18n */ { id: "Welcome message", comment: "Form field name: the direct message new members get" },
  systemPrompt: /* i18n */ { id: "System prompt", comment: "Form field name: an Agent's instructions" },
  model: /* i18n */ { id: "Model", comment: "Form field name: an AI model" },
  suggestedQuestions: /* i18n */ { id: "Suggested questions", comment: "Form field name" },
  capabilities: /* i18n */ { id: "Capabilities", comment: "Form field name" },
  rules: /* i18n */ { id: "Community rules", comment: "Form field name" },
  brandColor: /* i18n */ { id: "Brand color", comment: "Form field name" },
});

/** One validation issue in the active language, without the field's name: "Can't be empty", "At most 200 characters". */
export function issueText(issue: Issue): string {
  const min = Number(issue.minimum);
  const max = Number(issue.maximum);
  const many = issue.origin === "array" || issue.origin === "set";
  const numeric = issue.origin === "number" || issue.origin === "int" || issue.origin === "bigint";
  switch (issue.code) {
    case "too_small":
      if (many) return i18n._(/* i18n */ { id: "Choose at least {min, plural, one {# item} other {# items}}", values: { min } });
      if (numeric) return i18n._(/* i18n */ { id: "Can't be less than {min}", values: { min } });
      if (issue.origin === "date") return i18n._(/* i18n */ { id: "Too early" });
      return min <= 1 ? i18n._(/* i18n */ { id: "Can't be empty" }) : i18n._(/* i18n */ { id: "At least {min, plural, one {# character} other {# characters}}", values: { min } });
    case "too_big":
      if (many) return i18n._(/* i18n */ { id: "At most {max, plural, one {# item} other {# items}}", values: { max } });
      if (numeric) return i18n._(/* i18n */ { id: "Can't be more than {max}", values: { max } });
      if (issue.origin === "date") return i18n._(/* i18n */ { id: "Too late" });
      return i18n._(/* i18n */ { id: "At most {max, plural, one {# character} other {# characters}}", values: { max } });
    case "invalid_format":
      if (issue.format === "email") return i18n._(/* i18n */ { id: "Invalid email address" });
      if (issue.format === "url") return i18n._(/* i18n */ { id: "Invalid link. Start it with https://" });
      if (issue.format === "datetime" || issue.format === "date" || issue.format === "time") return i18n._(/* i18n */ { id: "Invalid time format" });
      if (issue.format === "uuid" || issue.format === "guid") return i18n._(/* i18n */ { id: "Invalid link" });
      return i18n._(/* i18n */ { id: "Invalid format" });
    case "invalid_type":
      return /received undefined|received null/.test(issue.message ?? "") ? i18n._(/* i18n */ { id: "Required" }) : i18n._(/* i18n */ { id: "Invalid format" });
    case "invalid_value":
      return i18n._(/* i18n */ { id: "Pick one of the options" });
    case "not_multiple_of":
      return i18n._(/* i18n */ { id: "Must be a multiple of {divisor}", values: { divisor: issue.divisor ?? 1 } });
    case "unrecognized_keys":
      return i18n._(/* i18n */ { id: "Contains something that isn't recognized" });
    default:
      return i18n._(/* i18n */ { id: "Invalid format" });
  }
}

const fieldKey = (path: Issue["path"]) => (path ?? []).join(".");
/** The label of the deepest named segment of a path ("location.url" → Link); null when there is none. */
function fieldLabel(path: Issue["path"]) {
  for (const segment of [...(path ?? [])].reverse()) if (typeof segment === "string" && Object.hasOwn(FIELD_LABELS, segment)) return FIELD_LABELS[segment]!;
  return null;
}

const issuesOf = (error: unknown) => {
  const e = error as ApiErrorLike | null;
  const issues = e?.code === "BAD_REQUEST" ? e.data?.issues : undefined;
  return Array.isArray(issues) ? issues : null;
};

/**
 * A form's validation problems per field, in the active language: `{ title: "Can't be empty", "location.url": "Invalid
 * link…" }` (keys are the input's paths joined by "."). Empty when the error is not a validation error.
 */
export function fieldErrors(error: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of issuesOf(error) ?? []) out[fieldKey(issue.path)] ??= issueText(issue);
  return out;
}

function validationMessage(issues: Issue[]) {
  const [first] = issues;
  if (!first) return i18n._(ERROR_CODE_TEXT.BAD_REQUEST!);
  // Only ids failed to parse: a mangled link, not something the person typed.
  if (issues.every((i) => i.format === "uuid" || i.format === "guid")) return i18n._(/* i18n */ { id: "Invalid link, or the content no longer exists" });
  const field = fieldLabel(first.path);
  const problem = issueText(first);
  const text = field
    ? i18n._(/* i18n */ { id: "{field}: {problem}", comment: "A form field's name and what is wrong with it", values: { field, problem } })
    : i18n._(/* i18n */ { id: "Check what you entered: {problem}", values: { problem } });
  if (issues.length < 2) return text;
  return i18n._(/* i18n */ {
    id: "{text} ({count, plural, one {# more field to fix} other {# more fields to fix}})",
    comment: "A validation message, then how many other fields need fixing",
    values: { text, count: issues.length - 1 },
  });
}

/** What to show for an error from the API (or from fetching it), in the active language. */
export function errorMessage(error: unknown, fallback?: string): string {
  const otherwise = () => fallback ?? i18n._(GENERIC);
  if (!error) return otherwise();
  const e = error as ApiErrorLike & { apiMessage?: string };
  const reason = e.data?.reason;
  if (isErrorReason(reason)) return i18n._(errorDescriptor(reason, e.data?.params ?? {}, formatParam));
  const issues = issuesOf(error);
  if (issues) return validationMessage(issues);
  const message = e.apiMessage ?? e.message ?? "";
  // A Chinese message from the server (written for people) is shown as is to people reading Chinese.
  if (message && hasChinese(message) && currentLocale().startsWith("zh")) return message;
  if (e.code && ERROR_CODE_TEXT[e.code]) return i18n._(ERROR_CODE_TEXT[e.code]!);
  if (error instanceof TypeError || /failed to fetch|network request failed|fetch failed|load failed|networkerror/i.test(message)) return i18n._(OFFLINE);
  return otherwise();
}

/** Puts the translated text into `error.message` (once), keeping the API's English in `apiMessage`. */
export function localizeError<T>(error: T): T {
  if (error && typeof error === "object" && error instanceof Error && !("apiMessage" in error)) {
    const text = errorMessage(error);
    Object.defineProperty(error, "apiMessage", { value: error.message, enumerable: false });
    Object.defineProperty(error, "message", { value: text, writable: true, configurable: true });
  }
  return error;
}

const ALREADY_REGISTERED: MessageDescriptor = /* i18n */ { id: "This email is already registered. Just sign in." };
const OTHER_SIGN_IN: MessageDescriptor = /* i18n */ { id: "This email is already registered another way. Sign in with an email code first." };
const OAUTH_FAILED: MessageDescriptor = /* i18n */ { id: "Third-party sign-in failed. Please try again." };
const SIGN_IN_EXPIRED: MessageDescriptor = /* i18n */ { id: "Sign-in expired. Please try again." };

/** Better Auth answers in English: the sign-in and sign-up errors people can run into, as messages. */
const AUTH_ERRORS: Record<string, MessageDescriptor> = {
  INVALID_EMAIL_OR_PASSWORD: /* i18n */ { id: "Incorrect email or password" },
  INVALID_EMAIL: /* i18n */ { id: "Invalid email address" },
  PASSWORD_TOO_SHORT: /* i18n */ { id: "Password must be at least 8 characters" },
  PASSWORD_TOO_LONG: /* i18n */ { id: "Password is too long" },
  USER_ALREADY_EXISTS: ALREADY_REGISTERED,
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: ALREADY_REGISTERED,
  INVALID_OTP: /* i18n */ { id: "Incorrect code. Check it and try again." },
  OTP_EXPIRED: /* i18n */ { id: "The code has expired. Send a new one." },
  TOO_MANY_ATTEMPTS: /* i18n */ { id: "Too many attempts. Send a new code." },
  INVALID_TOKEN: /* i18n */ { id: "This link is invalid or has expired. Get a new one." },
  EMAIL_REMOVED: /* i18n */ { id: "This email was removed from the community and can't sign up again" },
  INVITE_ONLY: /* i18n */ { id: "This community is invite-only. Sign up with an invite link." },
  EMAIL_NOT_SENT: ERROR_CODE_TEXT.EMAIL_NOT_SENT!,
  CAPTCHA_FAILED: ERROR_TEXT.CAPTCHA_FAILED,
  // Google / Apple (the codes Better Auth puts on the error redirect, or answers to the app's ID-token sign-in)
  OAUTH_LINK_ERROR: OTHER_SIGN_IN,
  account_not_linked: OTHER_SIGN_IN,
  access_denied: /* i18n */ { id: "Sign-in canceled" },
  email_not_found: /* i18n */ { id: "Couldn't get this account's email. Try another way to sign in." },
  unable_to_create_user: OAUTH_FAILED,
  unable_to_get_user_info: OAUTH_FAILED,
  invalid_code: OAUTH_FAILED,
  state_mismatch: SIGN_IN_EXPIRED,
  please_restart_the_process: SIGN_IN_EXPIRED,
};

/** Which "continue with" buttons to show (GET /api/public/sign-in-providers). */
export type SignInProviders = { google: boolean; apple: boolean; appleNative: boolean };

/** A sign-in or sign-up error (Better Auth's `{ code, status, message }`) in the active language. */
export function authErrorMessage(error: { code?: string; status?: number; message?: string }, fallback: string) {
  if (error.status === 429) return i18n._(/* i18n */ { id: "Too many attempts. Please try again later." });
  if (error.code && AUTH_ERRORS[error.code]) return i18n._(AUTH_ERRORS[error.code]!);
  return errorMessage({ code: error.code, message: error.message }, fallback);
}
