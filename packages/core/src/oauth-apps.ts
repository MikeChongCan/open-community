import { and, count, eq, gt, inArray, isNull, max, or, sql } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { assertSettingsAdmin, getSetting, settingsStoreOf } from "./settings";

/**
 * Connected apps: OAuth clients (MCP apps such as Claude or ChatGPT) that people connected to this instance's `/mcp`
 * through the OAuth 2.1 flow (Better Auth's MCP plugin stores them). Admins see who authorized what and can revoke it.
 * Access tokens for `/mcp` are short-lived JWTs; the API also requires a live consent on every call (`oauthGrantActive`),
 * so revoking here stops them at once.
 */

const { oauthClients: clients, oauthConsents: consents, oauthRefreshTokens: refreshTokens, oauthAccessTokens: accessTokens, users } = schema;

export async function listConnectedApps(ctx: Ctx) {
  await assertSettingsAdmin(ctx, "settings.read");
  const rows = await ctx.db.select().from(clients).orderBy(sql`${clients.createdAt} desc nulls last`);
  if (!rows.length) return { items: [] };
  const ids = rows.map((c) => c.clientId);
  const grants = await ctx.db
    .select({ clientId: consents.clientId, userId: consents.userId, scopes: consents.scopes, createdAt: consents.createdAt, userName: users.name, userEmail: users.email })
    .from(consents)
    .leftJoin(users, eq(users.id, consents.userId))
    .where(inArray(consents.clientId, ids));
  const tokens = await ctx.db
    .select({ clientId: refreshTokens.clientId, userId: refreshTokens.userId, n: count(), last: max(refreshTokens.createdAt) })
    .from(refreshTokens)
    .where(and(inArray(refreshTokens.clientId, ids), isNull(refreshTokens.revoked), or(isNull(refreshTokens.expiresAt), gt(refreshTokens.expiresAt, new Date()))))
    .groupBy(refreshTokens.clientId, refreshTokens.userId);
  const tokenOf = (clientId: string, userId: string | null) => tokens.find((t) => t.clientId === clientId && t.userId === userId);
  return {
    items: rows.map((c) => ({
      clientId: c.clientId,
      name: c.name,
      uri: c.uri,
      icon: c.icon,
      disabled: !!c.disabled,
      createdAt: c.createdAt?.toISOString() ?? null,
      grants: grants
        .filter((g) => g.clientId === c.clientId)
        .map((g) => {
          const t = tokenOf(c.clientId, g.userId);
          return {
            userId: g.userId,
            userName: g.userName,
            userEmail: g.userEmail,
            scopes: g.scopes,
            connectedAt: g.createdAt?.toISOString() ?? null,
            activeRefreshTokens: Number(t?.n ?? 0),
            lastUsedAt: t?.last ? new Date(t.last).toISOString() : null,
          };
        }),
    })),
  };
}

/** Revokes an app's consents and tokens (only one person's with `userId`); `disable` also blocks the client. */
export async function revokeConnectedApp(ctx: Ctx, input: { clientId: string; userId?: string; disable?: boolean }) {
  await assertSettingsAdmin(ctx, "settings.write");
  const [client] = await ctx.db.select({ clientId: clients.clientId }).from(clients).where(eq(clients.clientId, input.clientId));
  if (!client) throw new DomainError("NOT_FOUND", "App not found");
  return revokeOAuthGrants(ctx.db, input);
}

export async function revokeOAuthGrants(db: Db, input: { clientId: string; userId?: string; disable?: boolean }) {
  return db.transaction(async (tx) => {
    const removed = await tx
      .delete(consents)
      .where(and(eq(consents.clientId, input.clientId), input.userId ? eq(consents.userId, input.userId) : undefined))
      .returning({ id: consents.id });
    const now = new Date();
    const r = await tx
      .update(refreshTokens)
      .set({ revoked: now })
      .where(and(eq(refreshTokens.clientId, input.clientId), isNull(refreshTokens.revoked), input.userId ? eq(refreshTokens.userId, input.userId) : undefined))
      .returning({ id: refreshTokens.id });
    const a = await tx
      .update(accessTokens)
      .set({ revoked: now })
      .where(and(eq(accessTokens.clientId, input.clientId), isNull(accessTokens.revoked), input.userId ? eq(accessTokens.userId, input.userId) : undefined))
      .returning({ id: accessTokens.id });
    if (input.disable) await tx.update(clients).set({ disabled: true, updatedAt: now }).where(eq(clients.clientId, input.clientId));
    return { revokedGrants: removed.length, revokedTokens: r.length + a.length };
  });
}

/**
 * Whether an access token's grant still stands: the client is enabled and the person's consent has not been revoked.
 * Checked on every `/mcp` call, so revoking an app or a consent takes effect before its JWTs expire.
 */
export async function oauthGrantActive(db: Db, clientId: string, userId: string) {
  const [row] = await db
    .select({ id: consents.id, disabled: clients.disabled })
    .from(consents)
    .innerJoin(clients, eq(clients.clientId, consents.clientId))
    .where(and(eq(consents.clientId, clientId), eq(consents.userId, userId)))
    .limit(1);
  return !!row && !row.disabled;
}

// --- Payments settings test ----------------------------------------------------------------------

/**
 * Checks the Stripe key against Stripe (`GET /v1/checkout/sessions?limit=1`, which a restricted key for selling courses
 * can read), without returning any key material.
 */
export async function testPaymentsSettings(ctx: Ctx, opts: { fetch?: typeof fetch } = {}) {
  await assertSettingsAdmin(ctx);
  const store = settingsStoreOf(ctx);
  const key = await store.get("payments.stripeSecretKey");
  const webhookSecretSet = !!(await store.get("payments.stripeWebhookSecret"));
  if (!key) return { ok: false, mode: null, keyType: null, webhookSecretSet, error: { code: "not_configured", message: "No Stripe secret key is set" } };
  const keyType = key.startsWith("rk_") ? ("restricted" as const) : key.startsWith("sk_") ? ("secret" as const) : null;
  const mode = /_live_/.test(key) ? ("live" as const) : /_test_/.test(key) ? ("test" as const) : null;
  if (!keyType) return { ok: false, mode, keyType, webhookSecretSet, error: { code: "invalid_key", message: "Stripe keys start with sk_ or rk_" } };
  try {
    const res = await (opts.fetch ?? fetch)("https://api.stripe.com/v1/checkout/sessions?limit=1", {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return { ok: true, mode, keyType, webhookSecretSet, error: null };
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: string; type?: string } };
    const code = res.status === 401 ? "auth" : res.status === 403 ? "insufficient_permissions" : body.error?.code ?? `http_${res.status}`;
    // Stripe echoes part of a wrong key in its message: never pass that on.
    const message =
      res.status === 401 ? "Stripe rejected the key" : res.status === 403 ? "The key lacks permission to read Checkout Sessions" : (body.error?.message ?? `Stripe answered ${res.status}`).replace(/\b(sk|rk|pk)_[A-Za-z0-9_*]+/g, "[key]");
    return { ok: false, mode, keyType, webhookSecretSet, error: { code, message } };
  } catch (error) {
    return { ok: false, mode, keyType, webhookSecretSet, error: { code: "network", message: error instanceof Error ? error.message : String(error) } };
  }
}

/** For commerce modules: the effective Stripe secret key (environment STRIPE_SECRET_KEY > settings), or undefined. */
export const stripeSecretKey = (db: Db) => getSetting(db, "payments.stripeSecretKey");
