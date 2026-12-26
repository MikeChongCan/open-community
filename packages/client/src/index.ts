import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import type { Contract } from "@terminus/contract";
import { currentLocale } from "./format";
import { localizeError } from "./errors";

/** Per-call options, as the last argument: `client.invites.accept(input, { context: { headers } })`. */
export type ClientContext = { headers?: Record<string, string> };
export type Client = ContractRouterClient<Contract, ClientContext>;
export type Orpc = ReturnType<typeof createTanstackQueryUtils<Client>>;

export type ClientOptions = {
  /** Absolute base URL of the API, e.g. http://localhost:3000. */
  baseUrl: string;
  /** Extra request headers, e.g. the session cookie on React Native or an API key. */
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
  /** Another fetch, e.g. Expo's streaming fetch for live events on React Native. */
  fetch?: (request: Request, init: RequestInit) => Promise<Response>;
};

/**
 * Typed client + TanStack Query helpers shared by web and mobile. Sends the session cookie. Errors it throws carry
 * text in the active language in `message` (see `errorMessage`); the API's English stays in `apiMessage`.
 */
export function createClient({ baseUrl, headers, fetch: fetchImpl = (request, init) => fetch(request, init) }: ClientOptions) {
  const link = new RPCLink<ClientContext>({
    url: `${baseUrl}/rpc`,
    // The app's active language, so labels the API translates (notification types, reactions, levels…) match the UI.
    headers: async ({ context }) => ({ "x-terminus-locale": currentLocale(), ...(headers ? await headers() : {}), ...context.headers }),
    fetch: (request, init) => fetchImpl(request, { ...init, credentials: "include" }),
    interceptors: [({ next }) => next().catch((error: unknown) => Promise.reject(localizeError(error)))],
  });
  const client: Client = createORPCClient(link);
  return { client, orpc: createTanstackQueryUtils(client) };
}

export type { Contract };

export { authErrorMessage, errorMessage, FIELD_LABELS, fieldErrors, issueText, localizeError } from "./errors";
export type { SignInProviders } from "./errors";

export {
  NOTIFICATION_CATEGORY_LABELS,
  NOTIFICATION_CHANNEL_LABELS,
  NOTIFICATION_FILTER_CHIPS,
  NOTIFICATION_TAB_LABELS,
  formatEventNotification,
  notificationConversation,
  notificationDetail,
  notificationLabel,
  notificationPostId,
} from "./notifications";
export {
  chatInvalidationKeys,
  DM_RESTRICTION_TEXT,
  invalidateForEvent,
  type ChatInvalidationKeys,
  type ChatStreamEvent,
  type DmRestrictionCode,
} from "./chat";
export { certificateUrl, COURSE_ACCESS_LABELS, COURSE_ROLE_LABELS, courseLockText, linkedInLinks, SUBMISSION_STATUS_LABELS, type CourseLock } from "./courses";
export { FILTER_OP_LABELS, ONLINE_LABELS, PROFILE_FIELD_TYPE_LABELS, formatFieldValue, isBlockable, onlineLabel, tagColors, tagTextColor } from "./members";
export { joinTarget, type JoinTarget } from "./communities";
export { brandColorReadable, brandContrast, brandTokens, contrastRatio, DEFAULT_BRAND_COLOR, HEX_COLOR, MIN_BRAND_CONTRAST, mixOklab, type BrandTokens } from "@terminus/contract";
export { avatarFill, avatarInitials } from "./identity";
export { acceptFor, formatBytes, isImageType, UPLOAD_LIMITS, type UploadPurpose } from "@terminus/contract/uploads";
export { LANDING_ASSET_MAX_BYTES, LANDING_ASSET_TYPES, LANDING_HTML_MAX_CHARS, LANDING_PLACEHOLDERS, LANDING_STYLESHEET_HOSTS, LANDING_VIDEO_HOSTS, type LandingPlaceholder } from "@terminus/contract/landing";
export { LAUNCH_MODES, WAITLIST_FOUND_VIA_VALUES, WAITLIST_REFERRAL_BOOST, WAITLIST_STATUSES, type LaunchMode, type WaitlistFoundVia, type WaitlistStatus } from "@terminus/contract/waitlist";
export { isSentAndDeleted, MAX_ATTEMPTS, withAttempt, withoutAttempt, type Attempt } from "./attempts";
export { uploadFile, uploadProblem, type UploadTarget } from "./uploads";
export { absoluteSrc, EMBED_PROVIDERS, embedSrc, GROUP_MENTION_IDS, previewText, safeHref, safeSrc } from "@terminus/contract/richtext";
export { currentLocale, daysBetween, formatChatTime, formatClock, formatClockRange, formatDate, formatDateTime, formatFull, formatNumber, formatRelative, formatShortTime, formatTime, intlTag } from "./format";
export { deviceTimeZone, followSavedTimeZone, isTimeZone, setSavedTimeZone, viewerTimeZone, zonedInstant, zonedParts } from "./time-zone";
export { formatList, translatedLabels } from "./labels";
export { COMMENT_SORTS, levelTitle, levelUnlockText, POST_SORTS, REPORT_REASONS, REVIEW_REASONS, visibleMeta, type ReportReason } from "./posts";
export { docToText, EMPTY_DOC, isEmptyDoc, postExcerpt, textToDoc, type Doc, type MentionPick, type RichNode } from "./richtext";
export { ADMISSION_LABELS, FORM_LABELS, PHASE_LABELS, RUN_SOURCE_LABELS, RUN_STATUS_LABELS, runDates, seatsText, weekDates } from "./course-runs";
export { titleText } from "./title";
export { comingSoon, homeLead, homeNext, homeNextText, nextCourse, railQueries, waitingDiscussions, type HomeNext, type Waiting } from "./rail";
export { flatPages, flatSearchPages, pageOptions, searchPageOptions } from "./pages";
export { highlightParts } from "./highlight";
export { addDays, addMonths, CALENDAR_WEEKDAYS, calendarDays, calendarRange, dayNumber, dayOf, dayStart, eventsByDay, formatDay, formatDayRange, isMultiDay, mondayIndex, monthStart, monthTitle, sameMonth, today, type CalendarDay } from "./calendar";
export { uploadVideo, VIDEO_STATUS_LABELS, VIDEO_TYPES } from "./videos";
