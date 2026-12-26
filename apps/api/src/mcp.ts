import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { call, ORPCError, type AnyRouter } from "@orpc/server";
import type { Ctx } from "@terminus/core";
import { z } from "zod";

export type Route = { summary?: string; method?: string; path?: string; tags?: readonly string[] };
export type Leaf = { "~orpc": { inputSchema?: unknown; route: Route } };
const isLeaf = (v: unknown): v is Leaf => typeof v === "object" && v !== null && "~orpc" in v;

/** Every procedure (core and modules) becomes an MCP tool, e.g. `posts.create` → `posts_create`. */
function* procedures(node: object, path: string[] = []): Generator<[string[], Leaf]> {
  for (const [key, value] of Object.entries(node)) {
    if (isLeaf(value)) yield [[...path, key], value];
    else if (typeof value === "object" && value) yield* procedures(value, [...path, key]);
  }
}

/**
 * The procedures operators call as tools (MCP, the admin CLI): every one except live streams, which never end, and
 * web-only actions (a billing portal link, account deletion).
 */
export function* operatorProcedures(router: object): Generator<{ name: string; path: string[]; procedure: Leaf; route: Route }> {
  for (const [path, procedure] of procedures(router)) {
    const { route } = procedure["~orpc"];
    if (route.tags?.includes("realtime") || route.tags?.includes("web-only")) continue;
    yield { name: path.join("."), path, procedure, route };
  }
}

/** Namespaces that are administration as a whole, whatever each procedure's summary says. */
const ADMIN_NAMESPACES = new Set(["settings", "oauthApps", "agents", "import", "workflows", "accessGroups", "landing", "waitlist"]);
/**
 * The write tools a member uses as themselves: posting, commenting, reacting, voting, RSVP, their own profile, saved
 * items (chat messages included), followed threads, enrollment and progress, checkout, DMs, notifications, uploads, reports, joining and leaving. These need
 * `community:write`; every other write needs `admin:write`, so a procedure added later fails closed until it is listed
 * here (test/mcp-scopes.test.ts lists every write procedure and fails on one that is not classified). Procedures that
 * also serve moderators (deleting a post or message) still check the caller's role themselves.
 */
export const MEMBER_WRITE_TOOLS: ReadonlySet<string> = new Set([
  // Me, communities, directory
  "me.updateProfile",
  "me.setTimezone",
  "me.switchCommunity",
  "communities.join",
  "invites.accept",
  "join.apply",
  "members.follow",
  "members.unfollow",
  // Saved items
  "bookmarks.save",
  "bookmarks.unsave",
  // Spaces as a member
  "spaces.join",
  "spaces.leave",
  "spaces.requestJoin",
  "spaces.withdrawJoinRequest",
  "spaces.markRead",
  // Posts, polls, comments, reactions, reports
  "posts.create",
  "posts.delete",
  "posts.bookmark",
  "posts.unbookmark",
  "posts.follow",
  "posts.unfollow",
  "polls.vote",
  "polls.undoVote",
  "comments.create",
  "comments.update",
  "reactions.toggle",
  "reports.create",
  // Learning: my enrollment and progress
  "courses.enroll",
  "courses.complete",
  "courses.uncomplete",
  "courses.watch",
  "courseOps.attemptQuiz",
  "courseOps.saveSubmission",
  "courseRuns.enroll",
  "courseRuns.apply",
  "courseRuns.leave",
  "courseRuns.respond",
  // Events and live rooms as a participant
  "events.rsvp",
  "events.resetCalendarFeeds",
  "live.join",
  "live.leave",
  "live.heartbeat",
  "live.signal",
  "live.token",
  // DMs and chat
  "chat.openDm",
  "chat.createGroup",
  "chat.leave",
  "chat.mute",
  "chat.unmute",
  "chat.send",
  "chat.edit",
  "chat.delete",
  "chat.markRead",
  "chat.markUnread",
  "chat.followThread",
  "chat.markThreadRead",
  "chat.typing",
  "chat.block",
  "chat.unblock",
  "chat.updateSettings",
  // Notifications (my own)
  "notifications.delete",
  "notifications.deleteRead",
  "notifications.markRead",
  "notifications.markPostRead",
  "notifications.updatePreferences",
  "notifications.registerPushToken",
  "notifications.unregisterPushToken",
  // Uploads (attachments), search and the assistant
  "uploads.create",
  "uploads.complete",
  "search.ask",
  "search.clearRecent",
  "assistant.start",
  "assistant.send",
  "assistant.rate",
  "assistant.handOff",
  // Modules
  "commerce-stripe.checkout",
  "commerce-stripe.joinGroup",
  "commerce-stripe.leaveGroup",
  "newsletter.subscribe",
  "newsletter.unsubscribe",
]);

/**
 * The OAuth scope a tool needs when the caller holds an OAuth access token: `admin:*` for administration (tagged
 * `admin`, an admin namespace, documented "(admins)" / "(human admins…)" / "…moderators)", or a write not in
 * `MEMBER_WRITE_TOOLS`), `community:*` otherwise; `*:read` for GET procedures and `*:write` for the rest. The
 * procedures still apply their own role checks.
 */
export function toolScope(path: string[], route: Route) {
  const write = route.method !== undefined && route.method !== "GET";
  const admin =
    route.tags?.includes("admin") ||
    ADMIN_NAMESPACES.has(path[0]!) ||
    /\((?:human |instance )?admins\b|moderators\)/.test(route.summary ?? "") ||
    (write && !MEMBER_WRITE_TOOLS.has(path.join(".")));
  return `${admin ? "admin" : "community"}:${write ? "write" : "read"}`;
}

/** The write (non-GET) procedures of a router as tool names (`posts.create`), with their route: what `toolScope` classifies. */
export function writeProcedures(router: object, prefix: string[] = []) {
  return [...procedures(router, prefix)]
    .filter(([, leaf]) => leaf["~orpc"].route.method !== undefined && leaf["~orpc"].route.method !== "GET" && !leaf["~orpc"].route.tags?.includes("web-only"))
    .map(([path, leaf]) => ({ name: path.join("."), path, route: leaf["~orpc"].route }));
}

/** Hears about unexpected tool errors (not the API's own 4xx errors), for error reporting. */
type OnToolError = (error: unknown, tool: string) => void;

function buildServer(router: AnyRouter, ctx: Ctx, onToolError?: OnToolError, scopes?: ReadonlySet<string>) {
  const server = new McpServer({ name: "terminus", version: "0.0.0" });
  for (const { path, procedure: proc, route } of operatorProcedures(router)) {
    const { inputSchema } = proc["~orpc"];
    // OAuth tokens list (and may call) only the tools their scopes cover.
    if (scopes && !scopes.has(toolScope(path, route))) continue;
    const isWrite = route.method !== undefined && route.method !== "GET";
    server.registerTool(
      path.join("_"),
      {
        description: route.summary ?? `${route.method ?? "POST"} ${route.path ?? path.join("/")}`,
        inputSchema: inputSchema instanceof z.ZodObject ? inputSchema.shape : undefined,
        annotations: { readOnlyHint: !isWrite, destructiveHint: route.method === "DELETE" },
      },
      async (args: unknown) => {
        try {
          const result = await call(proc as never, args ?? {}, { context: ctx });
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        } catch (e) {
          if (!(e instanceof ORPCError) || e.status >= 500) onToolError?.(e, path.join("."));
          const message = e instanceof ORPCError ? `${e.code}: ${e.message}` : String(e);
          return { isError: true, content: [{ type: "text", text: message }] };
        }
      },
    );
  }
  return server;
}

/**
 * Stateless Streamable HTTP: a fresh server per request, authenticated like any other API call. `scopes` (OAuth access
 * tokens) narrows the tools to those the token's scopes cover; API keys and sessions see every tool.
 */
export async function handleMcp(router: AnyRouter, req: Request, ctx: Ctx, onToolError?: OnToolError, scopes?: ReadonlySet<string>) {
  const server = buildServer(router, ctx, onToolError, scopes);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(req);
}
