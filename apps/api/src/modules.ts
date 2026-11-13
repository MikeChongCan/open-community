import type { TerminusModule } from "@terminus/sdk";
import type { EventHandlers } from "@terminus/core";
import { coreRouter } from "./router";

/**
 * The open-source core has no dependency on any module. A deployment ("edition", see
 * editions/) imports the modules it wants and passes them to createApp / runWorker / runMigrations.
 */
export function assertModules(modules: TerminusModule[]) {
  const ids = new Set<string>();
  for (const m of modules) {
    if (m.id in coreRouter || ids.has(m.id)) throw new Error(`Module id "${m.id}" collides with another namespace`);
    ids.add(m.id);
  }
}

export function composeRouter(modules: TerminusModule[]) {
  assertModules(modules);
  return { ...coreRouter, ...Object.fromEntries(modules.filter((m) => m.router).map((m) => [m.id, m.router!])) };
}

/** Core handlers (notification delivery) first, then each module's. */
export function composeEventHandlers(modules: TerminusModule[], core: EventHandlers = {}): EventHandlers {
  const handlers: EventHandlers = Object.fromEntries(Object.entries(core).map(([type, list]) => [type, [...list]]));
  for (const m of modules) {
    for (const [type, list] of Object.entries(m.events ?? {})) (handlers[type] ??= []).push(...list);
  }
  return handlers;
}
