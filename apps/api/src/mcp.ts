import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { call, ORPCError, type AnyRouter } from "@orpc/server";
import type { Ctx } from "@terminus/core";
import { z } from "zod";

type Leaf = { "~orpc": { inputSchema?: unknown; route: { summary?: string; method?: string; path?: string; tags?: readonly string[] } } };
const isLeaf = (v: unknown): v is Leaf => typeof v === "object" && v !== null && "~orpc" in v;

/** Every procedure (core and modules) becomes an MCP tool, e.g. `posts.create` → `posts_create`. */
function* procedures(node: object, path: string[] = []): Generator<[string[], Leaf]> {
  for (const [key, value] of Object.entries(node)) {
    if (isLeaf(value)) yield [[...path, key], value];
    else if (typeof value === "object" && value) yield* procedures(value, [...path, key]);
  }
}

/** Hears about unexpected tool errors (not the API's own 4xx errors), for error reporting. */
type OnToolError = (error: unknown, tool: string) => void;

function buildServer(router: AnyRouter, ctx: Ctx, onToolError?: OnToolError) {
  const server = new McpServer({ name: "terminus", version: "0.0.0" });
  for (const [path, proc] of procedures(router)) {
    const { inputSchema, route } = proc["~orpc"];
    // Live streams never end, so they are no use as a tool call.
    if (route.tags?.includes("realtime")) continue;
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

/** Stateless Streamable HTTP: a fresh server per request, authenticated like any other API call. */
export async function handleMcp(router: AnyRouter, req: Request, ctx: Ctx, onToolError?: OnToolError) {
  const server = buildServer(router, ctx, onToolError);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(req);
}
