import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import type { Contract } from "@terminus/contract";
import { localizeError } from "./errors";

export type Client = ContractRouterClient<Contract>;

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
 * Chinese text in `message` (see `errorMessage`); the API's English stays in `apiMessage`.
 */
export function createClient({ baseUrl, headers, fetch: fetchImpl = (request, init) => fetch(request, init) }: ClientOptions) {
  const link = new RPCLink({
    url: `${baseUrl}/rpc`,
    headers: async () => (headers ? await headers() : {}),
    fetch: (request, init) => fetchImpl(request, { ...init, credentials: "include" }),
    interceptors: [({ next }) => next().catch((error: unknown) => Promise.reject(localizeError(error)))],
  });
  const client: Client = createORPCClient(link);
  return { client, orpc: createTanstackQueryUtils(client) };
}

export type { Contract };

export { authErrorMessage, errorMessage, FIELD_LABELS, fieldErrors, issueText, localizeError } from "./errors";

export {
  NOTIFICATION_CATEGORY_LABELS,
  NOTIFICATION_CHANNEL_LABELS,
  NOTIFICATION_FILTER_CHIPS,
  NOTIFICATION_TAB_LABELS,
  notificationConversation,
  notificationLabel,
  notificationPostId,
} from "./notifications";
export { DM_RESTRICTION_TEXT, type DmRestrictionCode } from "./chat";
export { certificateUrl, COURSE_ACCESS_LABELS, COURSE_ROLE_LABELS, courseLockText, linkedInLinks, SUBMISSION_STATUS_LABELS, type CourseLock } from "./courses";
export { FILTER_OP_LABELS, ONLINE_LABELS, PROFILE_FIELD_TYPE_LABELS, formatFieldValue, isBlockable, onlineLabel, tagTextColor } from "./members";
export { joinTarget, type JoinTarget } from "./communities";
export { brandColorReadable, contrastRatio, DEFAULT_BRAND_COLOR, HEX_COLOR, MIN_BRAND_CONTRAST } from "@terminus/contract";
export { acceptFor, formatBytes, isImageType, UPLOAD_LIMITS, uploadProblem, type UploadPurpose } from "@terminus/contract/uploads";
export { uploadFile, type UploadTarget } from "./uploads";
export { absoluteSrc, EMBED_PROVIDERS, embedSrc, GROUP_MENTION_IDS, safeHref, safeSrc } from "@terminus/contract/richtext";
export { formatChatTime, formatFull, formatRelative, formatTime } from "./format";
export { COMMENT_SORTS, levelTitle, levelUnlockText, POST_SORTS, REPORT_REASONS, REVIEW_REASONS, type ReportReason } from "./posts";
export { docToText, EMPTY_DOC, isEmptyDoc, textToDoc, type Doc, type MentionPick, type RichNode } from "./richtext";
export { ADMISSION_LABELS, FORM_LABELS, PHASE_LABELS, RUN_SOURCE_LABELS, RUN_STATUS_LABELS, runDates, seatsText, weekDates } from "./course-runs";
export { flatPages, flatSearchPages, pageOptions, searchPageOptions } from "./pages";
export { highlightParts } from "./highlight";
