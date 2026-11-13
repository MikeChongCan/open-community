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
import { DomainError, type Ctx, type EventHandlers } from "@terminus/core";
import type { Db } from "@terminus/db";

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
  webhook?: (request: Request, deps: { db: Db; communityId: string }) => Promise<Response>;
};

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
export type { Ctx, DomainEvent, EventHandler, EventHandlers } from "@terminus/core";
export { assertScope, DomainError } from "@terminus/core";
