import type { Brand } from "@terminus/config/brand";
import type { ErrorParams, ErrorReason } from "@terminus/contract/errors";
import type { Db, schema } from "@terminus/db";
import type { Locale } from "@terminus/i18n";
import type { Ai } from "./ai";
import type { SendEmail } from "./email";
import type { LiveProvider } from "./live";
import type { Realtime } from "./realtime";
import type { SettingsStore } from "./settings";
import type { FilesDeps } from "./uploads";
import type { VideoHosting } from "./videos";

export type ApiKeyScopes = { actions: string[]; spaceIds?: string[] };

/**
 * What admins set on an agent (issue #17), applied to every request it makes, whichever key it uses: the
 * space × action matrix, actions that wait for a person, a daily write quota and the "skip if answered" rule.
 */
export type AgentPolicy = {
  spacePermissions: schema.AgentSpacePermissions | null;
  approvalActions: string[];
  dailyQuota: number | null;
  skipIfAnswered: "off" | "any_human" | "staff" | "accepted";
};

export type Viewer = {
  id: string;
  communityId: string;
  kind: "human" | "agent";
  role: "admin" | "moderator" | "member";
  /** `pending` members (awaiting join approval) may only read and submit their join request or accept an invite. */
  status?: "active" | "pending";
  /** Present when the request is authenticated with an API key (agents, integrations). */
  scopes?: ApiKeyScopes;
  /** Present when an agent acts on behalf of a human member. */
  viaAgentId?: string;
  /** Agents: the admins' settings for it (absent for people, and for agents without an `agents` row). */
  agent?: AgentPolicy;
};

/** A paid course's price, as the payment module offers it (amount in minor units, currency ISO 4217 lowercase). */
/**
 * One way to buy a course: its one-time price (`planId` null) or a recurring plan (`month` / `year`) a payment module
 * sells as a subscription. Checkout names the plan.
 */
export type CoursePurchaseOption = { planId: string | null; interval: "one_time" | "month" | "year"; amount: number; currency: string; priceDisplay: string };
/** `amount`/`priceDisplay` are the headline price (the one-time price, else the first plan); `options` lists every way to buy. */
export type CoursePurchaseOffer = { amount: number; currency: string; priceDisplay: string; purchasable: boolean; options?: CoursePurchaseOption[] };

/**
 * Supplied by a payment module (e.g. commerce-stripe, through `TerminusModule.coursePurchase`): the offers for paid
 * courses of a community. Courses it does not sell are left out. The core never knows the provider.
 */
/** `communitySlug` is the deployment's main community (COMMUNITY_SLUG), filled in by the API. */
export type CoursePurchaseProvider = (db: Db, input: { communityId: string; courseIds: string[]; communitySlug?: string }) => Promise<Map<string, CoursePurchaseOffer>>;

/** The signed-in person behind a human session (Better Auth), as opposed to their member in one community. */
export type SessionUser = { id: string; name: string; email: string; image: string | null };

export type Ctx = {
  db: Db;
  viewer: Viewer;
  /** Human sessions only (never API keys): the session the viewer was resolved from, which switches communities. */
  session?: { id: string; user: SessionUser };
  /** Delivers emails (invitations, seats). Absent in contexts that never send mail (then they are logged). */
  sendEmail?: SendEmail;
  /** The language of the app that made the request (X-Terminus-Locale); labels the API translates for the viewer use it first. */
  locale?: Locale;
  /** Public URL of the web app, for links in emails. */
  webUrl?: string;
  /** Auth secret used to sign public links, when configured. */
  secret?: string;
  /** Live chat updates. Absent where nobody listens (workers, scripts). */
  realtime?: Realtime;
  /** Embeddings and text generation (search, Ask, summaries); absent: configured from the environment. */
  ai?: Ai;
  /** File storage for uploads (API only). */
  files?: FilesDeps;
  /** Lesson video hosting (Cloudflare Stream or the file storage; API and importers). */
  videos?: VideoHosting;
  /** Prices of paid courses, from the payment module when one is loaded. */
  coursePurchase?: CoursePurchaseProvider;
  /** The deployment's community (COMMUNITY_SLUG): its admins manage instance settings. */
  communitySlug?: string;
  /** How the request came in: an MCP tool call, the operator's admin CLI on the server, or the apps and REST/RPC (absent). */
  via?: "mcp" | "cli";
  /** The OAuth client (an MCP app) whose access token authenticated the request. */
  oauthClientId?: string;
  /**
   * Whether the browser that sent this request passed the deployment's human check (Turnstile). Absent when there is
   * none, and for callers that are not a signed-in browser (API keys, MCP, the CLI); see `requireHuman`.
   */
  verifyHuman?: () => Promise<boolean>;
  /** Runtime settings (email, storage, payments, brand, live); default: `settingsFor(db)`. */
  settings?: SettingsStore;
  /** A media server for live rooms, from a module (e.g. live-livekit); live rooms use the built-in mesh without one. */
  liveProvider?: LiveProvider;
  /** The deployment's brand as pages show it (BRAND_* > settings center > default); default: `settingsBrand` of the settings. */
  brand?: () => Promise<Brand>;
  /** A module subscribes confirmed waitlist sign-ups who tick "also send me the newsletter" (it handles `waitlist.confirmed`). */
  newsletterSignup?: boolean;
};

/** Refuses a signed-in browser that did not pass the deployment's human check, on deployments that have one. */
export async function requireHuman(ctx: Pick<Ctx, "verifyHuman">) {
  if (ctx.verifyHuman && !(await ctx.verifyHuman())) throw new DomainError("FORBIDDEN", "Could not verify that you are human", "CAPTCHA_FAILED");
}

/**
 * A refusal the API reports as `code` with an English `message` (for API and MCP consumers). `reason` is the stable
 * code the apps translate (ERROR_TEXT in @terminus/contract/errors), `params` fill its placeholders.
 */
export class DomainError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "FORBIDDEN" | "BAD_REQUEST" | "CONFLICT" | "TOO_MANY_REQUESTS",
    message: string,
    readonly reason?: ErrorReason,
    readonly params?: ErrorParams,
  ) {
    super(message);
  }

  /** What the API sends besides code and message (the `data` of an RPC error). */
  get data() {
    return this.reason ? { reason: this.reason, ...(this.params ? { params: this.params } : {}) } : undefined;
  }
}
