import { z } from "zod";
import { defaultCommunity, DomainError } from "@terminus/core";
import type { ModuleDeps } from "@terminus/sdk";
import { assertSignupAllowed, confirmSubscription, normalizeEmail, previewConfirmation, previewUnsubscribe, requestSubscription, sha256, unsubscribeByToken } from "./service";

/** The header the API server sets from the connection (see CLIENT_IP_HEADER in @terminus/auth); clients cannot forge it. */
const CLIENT_IP_HEADER = "x-terminus-client-ip";

const STATUS: Record<DomainError["code"], number> = { BAD_REQUEST: 400, NOT_FOUND: 404, FORBIDDEN: 403, CONFLICT: 409, TOO_MANY_REQUESTS: 429 };

const json = (body: unknown, status = 200, cache = "no-store") => Response.json(body, { status, headers: { "cache-control": cache } });
const NOT_FOUND = () => json({ code: "NOT_FOUND", message: "This link is not valid" }, 404);

const SignupInput = z.object({
  email: z.string().max(320),
  community: z.string().max(100).optional(),
  /** Honeypot: people never see it, form-filling bots do. */
  website: z.string().max(500).optional(),
});

/**
 * Unauthenticated routes under /api/public/newsletter, for visitors who are not signed in:
 * - GET  /info: the community a sign-up form belongs to (name, logo);
 * - POST /subscribe: the public form (rate-limited per client; the same answer whether or not the address is known);
 * - GET  /confirm/<token>: what the double opt-in link confirms; POST: confirm (the page's button, never on page open,
 *   so a mail scanner that opens links cannot subscribe someone);
 * - GET  /unsubscribe/<token>: what the link unsubscribes; POST: unsubscribe (also the List-Unsubscribe one-click POST).
 */
export async function publicRoutes(request: Request, deps: ModuleDeps & { path: string }): Promise<Response> {
  try {
    const parts = deps.path.split("/").filter(Boolean).map(decodePart);
    if (parts.includes(null)) return NOT_FOUND();
    const ip = request.headers.get(CLIENT_IP_HEADER);
    if (request.method === "GET" && parts.length === 1 && parts[0] === "info") {
      const c = await communityOf(deps, new URL(request.url).searchParams.get("community") ?? undefined);
      return json({ community: { name: c.name, slug: c.slug, logoUrl: c.logoUrl } }, 200, "public, max-age=60");
    }
    if (request.method === "POST" && parts.length === 1 && parts[0] === "subscribe") {
      const parsed = SignupInput.safeParse(await request.json().catch(() => null));
      if (!parsed.success || !normalizeEmail(parsed.data.email)) throw new DomainError("BAD_REQUEST", "Give a valid email address");
      const community = await communityOf(deps, parsed.data.community);
      await assertSignupAllowed(deps.db, sha256(`newsletter:${ip ?? "unknown"}`));
      if (!parsed.data.website) await requestSubscription(deps.db, { communityId: community.id, email: parsed.data.email, ip });
      return json({ ok: true }, 202);
    }
    if (parts.length === 2 && (parts[0] === "confirm" || parts[0] === "unsubscribe")) {
      if (!deps.secret) return NOT_FOUND();
      const token = parts[1]!;
      if (parts[0] === "confirm" && request.method === "GET") {
        const preview = await previewConfirmation(deps.db, deps.secret, token);
        return preview ? json(preview) : NOT_FOUND();
      }
      if (parts[0] === "confirm" && request.method === "POST") {
        const result = await confirmSubscription(deps.db, deps.secret, token, ip);
        if (!result) return NOT_FOUND();
        return json(result, result.status === "confirmed" ? 200 : 410);
      }
      if (parts[0] === "unsubscribe" && request.method === "GET") {
        const preview = await previewUnsubscribe(deps.db, deps.secret, token);
        return preview ? json(preview) : NOT_FOUND();
      }
      if (parts[0] === "unsubscribe" && request.method === "POST") {
        const result = await unsubscribeByToken(deps.db, deps.secret, token);
        return result ? json(result) : NOT_FOUND();
      }
    }
    return json({ code: "NOT_FOUND", message: "Not found" }, 404);
  } catch (error) {
    if (error instanceof DomainError) return json({ code: error.code, message: error.message }, STATUS[error.code]);
    throw error;
  }
}

function decodePart(part: string) {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

async function communityOf(deps: ModuleDeps, slug: string | undefined) {
  try {
    return await defaultCommunity(deps.db, slug ?? deps.communitySlug);
  } catch {
    throw new DomainError("NOT_FOUND", "Community not found");
  }
}
