import { and, eq } from "drizzle-orm";
import { courseBySlug, defaultCommunity, DomainError, purchasableCourse } from "@terminus/core";
import type { ModuleDeps, ModuleSeo } from "@terminus/sdk";
import { ClaimInput, GuestCheckoutInput } from "./contract";
import { publicGroup, publicGroups } from "./groups";
import { commerceStripeGroups } from "./schema";
import { claimOrder, publicOrderStatus, sha256, startCheckout } from "./service";
import type { CommerceStripeClient } from "./stripe";

/** The header the API server sets from the connection (see CLIENT_IP_HEADER in @terminus/auth); clients cannot forge it. */
const CLIENT_IP_HEADER = "x-terminus-client-ip";

const STATUS: Record<DomainError["code"], number> = { BAD_REQUEST: 400, NOT_FOUND: 404, FORBIDDEN: 403, CONFLICT: 409, TOO_MANY_REQUESTS: 429 };

const json = (body: unknown, status = 200, cache = "no-store") => Response.json(body, { status, headers: { "cache-control": cache } });
const errorResponse = (error: DomainError) => json({ code: error.code, message: error.message, ...(error.data ? { data: error.data } : {}) }, STATUS[error.code]);

/**
 * Unauthenticated routes under /api/public/commerce-stripe, for visitors who are not signed in:
 * - GET  /groups, /groups/<slug>: groups on public sales pages (name, text, plans, spaces that are not secret);
 * - POST /checkout: a guest checkout for a course or group on a public sales page (rate-limited per address);
 * - GET  /orders/<checkout session id>: what the success page polls (status and what was bought, no buyer data);
 * - POST /orders/<checkout session id>/claim: the guest's one-time sign-in after paying.
 */
export function publicRoutes(injected?: CommerceStripeClient) {
  return async (request: Request, deps: ModuleDeps & { path: string }): Promise<Response> => {
    try {
      const parts = deps.path.split("/").filter(Boolean);
      if (request.method === "GET" && parts[0] === "groups" && parts.length <= 2) {
        const community = await communityOf(deps, new URL(request.url).searchParams.get("community") ?? undefined);
        if (parts.length === 1) return json({ items: await publicGroups(deps.db, community.id, injected, deps.communitySlug) }, 200, "public, max-age=60");
        return json(await publicGroup(deps.db, community.id, segment(parts[1]!), injected, deps.communitySlug), 200, "public, max-age=60");
      }
      if (request.method === "POST" && parts.length === 1 && parts[0] === "checkout") return json(await guestCheckout(request, deps, injected));
      if (request.method === "GET" && parts.length === 2 && parts[0] === "orders") return json(await publicOrderStatus(deps.db, segment(parts[1]!)));
      if (request.method === "POST" && parts.length === 3 && parts[0] === "orders" && parts[2] === "claim") return json(await claim(request, deps, segment(parts[1]!)));
      return json({ code: "NOT_FOUND", message: "Not found" }, 404);
    } catch (error) {
      if (error instanceof DomainError) return errorResponse(error);
      throw error;
    }
  };
}

/** A path segment as text; a malformed percent-encoding names nothing here. */
function segment(raw: string) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new DomainError("NOT_FOUND", "Not found");
  }
}

async function communityOf(deps: ModuleDeps, slug: string | undefined) {
  try {
    return await defaultCommunity(deps.db, slug ?? deps.communitySlug);
  } catch {
    throw new DomainError("NOT_FOUND", "Community not found", "COMMUNITY_NOT_FOUND");
  }
}

async function body(request: Request) {
  return (await request.json().catch(() => ({}))) as unknown;
}

async function guestCheckout(request: Request, deps: ModuleDeps, injected?: CommerceStripeClient) {
  const parsed = GuestCheckoutInput.safeParse(await body(request));
  if (!parsed.success) throw new DomainError("BAD_REQUEST", "Give a course (courseId or slug) or a group (accessGroupId or groupSlug) and, optionally, a valid email", "CHECKOUT_INPUT_INVALID");
  const input = parsed.data;
  if (!deps.webUrl) throw new DomainError("BAD_REQUEST", "The web address (WEB_URL) is not configured", "PAYMENTS_NOT_CONFIGURED");
  const community = await communityOf(deps, input.community);
  let target: { courseId?: string; accessGroupId?: string };
  if (input.courseId || input.slug) {
    const found = input.courseId ? await purchasableCourse(deps.db, community.id, input.courseId) : await courseBySlug(deps.db, community.id, input.slug!);
    if (!found) throw new DomainError("NOT_FOUND", "Course not found", "COURSE_NOT_FOUND");
    target = { courseId: found.space.id };
  } else {
    const [listing] = await deps.db
      .select({ id: commerceStripeGroups.accessGroupId })
      .from(commerceStripeGroups)
      .where(and(eq(commerceStripeGroups.communityId, community.id), input.accessGroupId ? eq(commerceStripeGroups.accessGroupId, input.accessGroupId) : eq(commerceStripeGroups.slug, input.groupSlug!)));
    if (!listing) throw new DomainError("NOT_FOUND", "Group not found", "GROUP_NOT_FOUND");
    target = { accessGroupId: listing.id };
  }
  const clientHash = sha256(`commerce-stripe:${request.headers.get(CLIENT_IP_HEADER) ?? "unknown"}`);
  const result = await startCheckout(deps.db, { communityId: community.id, ...target, planId: input.planId, webUrl: deps.webUrl, email: input.email, guest: true, clientHash, locale: input.locale }, injected, deps.communitySlug);
  return { url: result.url, orderId: result.orderId };
}

async function claim(request: Request, deps: ModuleDeps, sessionId: string) {
  const parsed = ClaimInput.safeParse(await body(request));
  if (!parsed.success) throw new DomainError("BAD_REQUEST", "Missing claim", "PURCHASE_LOGIN_LINK_INVALID");
  if (!deps.issueSignInToken) throw new DomainError("BAD_REQUEST", "Sign-in is not available here", "PURCHASE_LOGIN_LINK_INVALID");
  const { userId, courseId, accessGroupId } = await claimOrder(deps.db, sessionId, parsed.data.claim);
  return { token: await deps.issueSignInToken(userId), courseId, accessGroupId };
}

/** Server-side SEO hook for `/groups/<slug>` public sales pages and `/sitemap.xml`. */
export function publicSeo(injected?: CommerceStripeClient): ModuleSeo {
  return {
    prefix: "/groups",
    async pages({ db, communityId, communitySlug }) {
      const groups = await publicGroups(db, communityId, injected, communitySlug);
      return groups.map((g) => ({ path: `/groups/${encodeURIComponent(g.slug)}` }));
    },
    async page({ db, communityId, communitySlug, path }) {
      const parts = path.replace(/\/+$/, "").split("/").filter(Boolean);
      if (parts.length !== 2 || parts[0] !== "groups") return null;
      let slug: string;
      try {
        slug = decodeURIComponent(parts[1]!);
      } catch {
        return null;
      }
      let g: Awaited<ReturnType<typeof publicGroup>>;
      try {
        g = await publicGroup(db, communityId, slug, injected, communitySlug);
      } catch (error) {
        if (error instanceof DomainError && error.code === "NOT_FOUND") return null;
        throw error;
      }
      const offer =
        g.mode !== "free" && g.plans.length > 0
          ? {
              amount: g.plans[0]!.amount,
              currency: g.plans[0]!.currency,
              purchasable: g.purchasable,
              options: g.plans.map((p) => ({ interval: p.interval, amount: p.amount, currency: p.currency })),
            }
          : null;
      return {
        path: `/groups/${encodeURIComponent(g.slug)}`,
        title: g.name,
        description: g.subtitle ?? g.description,
        offer,
      };
    },
  };
}
