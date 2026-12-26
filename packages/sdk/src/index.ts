/**
 * @terminus/sdk: the public extension API of the open-source community core.
 *
 * A module (newsletter, marketing email, paywalls, ...) is a package that default-exports
 * `defineModule(...)`. The core never imports modules; a deployment chooses which modules to
 * load (TERMINUS_MODULES). A module may:
 * - own tables (prefixed with its id) and ship its own migrations,
 * - expose procedures, which appear in RPC, REST/OpenAPI and as MCP tools for agents,
 * - react to domain events from the core outbox,
 * - declare API-key scopes for its actions.
 * Modules use core data only through `@terminus/core` services, domain events and foreign keys
 * to core ids, never by writing to core tables.
 */
import { implement, ORPCError, os, type AnyRouter } from "@orpc/server";
import { DomainError, type CoursePurchaseProvider, type Ctx, type EventHandlers, type LiveProvider, type Realtime, type SendEmail } from "@terminus/core";
import type { Db } from "@terminus/db";

/** What the API hands a module's public handlers (webhooks and public routes). */
export type ModuleDeps = {
  db: Db;
  /** Delivers email (the API's mailer); absent in tests that do not send mail. */
  sendEmail?: SendEmail;
  /** Public URL of the web app, for redirects and links. */
  webUrl?: string;
  /** Public URL of the API (webhook addresses), when known. */
  apiUrl?: string;
  /** The community visitors land in when a public request names none (COMMUNITY_SLUG). */
  communitySlug?: string;
  /**
   * Signs a user in from a public flow (e.g. the page after a guest checkout): a single-use token, valid for about a
   * minute, that the browser exchanges at Better Auth's `POST /api/auth/one-time-token/verify` for a session cookie.
   * Absent when the API runs without session auth.
   */
  issueSignInToken?: (userId: string) => Promise<string>;
  /** Live updates to the apps (e.g. a live room's roster changed after a media server's webhook). */
  realtime?: Realtime;
  /** Signs and verifies public links (confirmation, unsubscribe); the API and the worker share it. */
  secret?: string;
};

/** One pricing option on a module's public sales page, for schema.org Offer JSON-LD. */
export type SeoOfferOption = { interval: "one_time" | "month" | "year"; amount: number; currency: string };

/** One public page a module contributes to server-side SEO (head tags, Open Graph, JSON-LD). */
export type SeoPage = {
  /** Leading-slash path, e.g. `/groups/pro`. */
  path: string;
  /** Page title (without the brand suffix; the API appends `| ${brand.name}`). */
  title: string;
  /** Short description (clipped by the API; falls back to the brand's description). */
  description?: string | null;
  /** Optional cover image URL (relative or absolute). */
  image?: string | null;
  /** Paid offer for a product sales page (sets `og:type=product` and schema.org `Product` + `Offer`). */
  offer?: { amount: number; currency: string; purchasable: boolean; options: SeoOfferOption[] } | null;
};

/**
 * Server-side SEO hook for a module that owns public pages under a prefix (e.g. `/groups/<slug>`):
 * - `prefix`: leading-slash path prefix the module owns (e.g. `/groups`).
 * - `pages`: public paths to include in `/sitemap.xml`.
 * - `page`: resolves one path under `prefix` to its `SeoPage`, or `null` when unknown or not public.
 */
export type ModuleSeo = {
  prefix: string;
  pages: (deps: { db: Db; communityId: string; communitySlug?: string }) => Promise<{ path: string }[]>;
  page: (deps: { db: Db; communityId: string; communitySlug?: string; path: string }) => Promise<SeoPage | null>;
};

export type TerminusModule = {
  /** Kebab-case id; namespaces the module's API (`/rpc/<id>/...`), MCP tools and scopes. */
  id: string;
  name: string;
  description?: string;
  router?: AnyRouter;
  events?: EventHandlers;
  /** API-key actions introduced by this module, e.g. `newsletter.subscribe`. */
  scopes?: string[];
  /** Drizzle migrations for the module's own tables, tracked in their own journal table. */
  migrations?: { folder: string };
  /** POST /api/webhooks/<module id>/<communityId>. Public: the handler must verify its provider's signature. */
  webhook?: (request: Request, deps: ModuleDeps & { communityId: string }) => Promise<Response>;
  /**
   * Unauthenticated routes under `/api/public/<module id>/*` (any method), for visitors who are not signed in (guest
   * checkout, order status). The handler gets the request with `path` relative to that prefix and must apply its own
   * rate limits and reveal nothing private.
   */
  publicRoutes?: (request: Request, deps: ModuleDeps & { path: string }) => Promise<Response>;
  /** Prices of paid courses for the core's course API and public sales pages (one payment module per deployment). */
  coursePurchase?: CoursePurchaseProvider;
  /**
   * A media server for live rooms (one per deployment). Rooms use it while `available` says it is configured, else the
   * core's built-in peer-to-peer mesh. Its webhooks go through `webhook`.
   */
  liveProvider?: LiveProvider;
  /** Public pages this module contributes to server-side SEO head tags and `/sitemap.xml` (e.g. `/groups/<slug>`). */
  seo?: ModuleSeo;
  /**
   * Periodic jobs the worker runs (one worker at a time per job name, failures reported), e.g. ending access whose
   * grace period ran out. `everyMs` is the pause between runs.
   */
  scheduled?: ScheduledJob[];
};

/** A module's periodic job (see `TerminusModule.scheduled`). */
export type ScheduledJob = { name: string; everyMs: number; run: (deps: ScheduledJobDeps) => Promise<unknown> };

/** What the worker hands a module's periodic job: the database, and for jobs that send mail the mailer, web URL and link secret. */
export type ScheduledJobDeps = { db: Db; sendEmail?: SendEmail; webUrl?: string; secret?: string };

export function defineModule<const T extends TerminusModule>(module: T): T {
  if (!/^[a-z][a-z0-9-]*$/.test(module.id)) throw new Error(`Invalid module id "${module.id}"`);
  return module;
}

/**
 * Base for implementing a contract with the request context. Maps core DomainErrors to API
 * errors; shared by the core router and every module router:
 *   const os = implement(contract).$context<Ctx>().use(domainErrors);
 */
export const domainErrors = os.$context<Ctx>().middleware(async ({ next }) => {
  try {
    return await next();
  } catch (e) {
    if (e instanceof DomainError) throw new ORPCError(e.code, { message: e.message, data: e.data });
    throw e;
  }
});

export { implement };
export type { Ctx, DomainEvent, EventHandler, EventHandlers, LiveProvider } from "@terminus/core";
export { assertScope, DomainError } from "@terminus/core";
