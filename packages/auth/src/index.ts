import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { emailOTP } from "better-auth/plugins/email-otp";
import { magicLink } from "better-auth/plugins/magic-link";
import { oneTimeToken } from "better-auth/plugins/one-time-token";
import { expo } from "@better-auth/expo";
import { jwt } from "better-auth/plugins/jwt";
import { mcp } from "@better-auth/mcp";
import { createResourceServerChallenge, oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { verifyJwsAccessToken } from "better-auth/oauth2";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { AsyncLocalStorage } from "node:async_hooks";
import { apple, google } from "better-auth/social-providers";
import { createHash } from "node:crypto";
import {
  defaultCommunity,
  ensureMember,
  hasWaitlistInvitation,
  languageForEmail,
  isUsableInvite,
  launchModeOf,
  markWaitlistJoined,
  logTransport,
  sessionMember,
  settingsFor,
  signInCodeEmail,
  signInLinkEmail,
  socialSignInConfig,
  type EmailMessage,
  type SendEmail,
  type SessionUser,
  type SettingsStore,
} from "@terminus/core";
import { and, asc, eq, inArray, isNull, lt, ne } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";

export type { SendEmail };

/** Set by the web invite page (/invite/:token) so signing up there gets past invite-only; accepting happens after sign-in. */
export const INVITE_COOKIE = "terminus_invite";

function inviteTokenOf(headers?: Headers) {
  const fromHeader = headers?.get("x-terminus-invite");
  if (fromHeader) return fromHeader;
  const cookie = headers?.get("cookie") ?? "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${INVITE_COOKIE}=([^;]+)`));
  return match ? decodeURIComponent(match[1]!) : null;
}

export type AuthOptions = {
  db: Db;
  /** Public URL of the API, e.g. http://localhost:3000. */
  baseURL: string;
  secret: string;
  /** Web and app origins allowed to call auth endpoints (cookies, redirects). */
  trustedOrigins: string[];
  /** Delivers emails (sign-in codes, magic links, invitations): `mailerFromEnv` in the API. Defaults to logging them, for development. */
  sendEmail?: SendEmail;
  /** Community a new user joins, and where sessions start; defaults to the oldest community. */
  communitySlug?: string;
  /**
   * Where sign-in rate limits are counted: in this process by default, which is right for one API process only;
   * `redisRateLimit` shares them between processes. `enabled` defaults to Better Auth's (production only).
   */
  rateLimit?: { storage?: RateLimitStorage; enabled?: boolean };
  /**
   * OAuth 2.1 authorization server for MCP clients (issue #43): `resource` is the canonical URL of `/mcp` (tokens are
   * audience-bound to it), `loginPage` and `consentPage` are the web app's pages. Off when absent.
   */
  mcp?: { resource: string; loginPage: string; consentPage: string };
  /** Where Google and Apple credentials (`auth.*`) and the launch mode (`site.launchMode`) are read, environment > settings center; default `settingsFor(db)`. */
  settings?: Pick<SettingsStore, "get">;
};

/**
 * OAuth scopes MCP clients can ask for. `community:*` cover the member-facing tools, `admin:*` the instance
 * administration tools (settings, connected apps, agents, imports, workflows). Only admins may grant `admin:*`.
 */
export const MCP_SCOPES = ["openid", "profile", "email", "offline_access", "community:read", "community:write", "admin:read", "admin:write"] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export type RateLimitStorage = {
  consume(key: string, rule: { window: number; max: number }): Promise<{ allowed: boolean; retryAfter: number | null }>;
};

/**
 * Request header carrying the client's address, set by the API server from the connection (see `clientAddress` in
 * @terminus/api); Better Auth's sign-in rate limits are per address. Without it every visitor shares one bucket.
 */
export const CLIENT_IP_HEADER = "x-terminus-client-ip";

/** The development email hook: prints the plain text (with the code or link) to the log. */
export const logEmail: SendEmail = (m: EmailMessage) => logTransport.send({ ...m, from: "", html: "", headers: {} });

/**
 * Hosts `/expo-authorization-proxy` may send a browser to (issue #52): the app hands the endpoint a provider
 * authorization URL and it answers with a redirect plus an OAuth state cookie, so anything else is an open redirect
 * and a way to plant a state cookie on a visitor.
 */
const AUTHORIZATION_HOSTS = ["accounts.google.com", "appleid.apple.com"];

/** Answer of a sign-in request whose email (code or link) could not be sent; Better Auth itself only logs the failure. */
export const EMAIL_NOT_SENT = { code: "EMAIL_NOT_SENT", message: "Couldn't send the email. Please try again later." };

/** A session created as "not remembered" (a day long, e.g. the guest-checkout sign-in) is never extended. */
const SHORT_SESSION_MS = 24 * 60 * 60_000;
const isShortSession = (session: { createdAt: Date | string; expiresAt: Date | string } | null | undefined) =>
  !!session && new Date(session.expiresAt).getTime() - new Date(session.createdAt).getTime() <= SHORT_SESSION_MS + 60_000;

export function createAuth({ db, baseURL, secret, trustedOrigins, sendEmail = logEmail, communitySlug, rateLimit, mcp: mcpOptions, settings = settingsFor(db) }: AuthOptions) {
  // Better Auth swallows errors thrown while sending sign-in mail and answers success; the request's store records them instead.
  const delivery = new AsyncLocalStorage<{ error?: unknown }>();
  /** Requests verifying a user's email, and when that began (see the user update hooks). */
  const verifying = new WeakMap<object, Date>();
  const signInEmail = async (m: EmailMessage) => {
    try {
      await sendEmail(m);
    } catch (error) {
      const store = delivery.getStore();
      if (store) store.error = error;
      throw error;
    }
  };
  /** An active admin of the deployment's community (who manages instance settings and connected apps). */
  const isInstanceAdmin = async (userId: string) => {
    const community = await defaultCommunity(db, communitySlug);
    const [actor] = await db
      .select({ role: schema.actors.role, status: schema.actors.status })
      .from(schema.actors)
      .where(and(eq(schema.actors.communityId, community.id), eq(schema.actors.userId, userId)));
    return actor?.role === "admin" && actor.status === "active";
  };
  const auth = betterAuth({
    baseURL,
    basePath: "/api/auth",
    secret,
    trustedOrigins,
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: schema.users,
        session: schema.sessions,
        account: schema.accounts,
        verification: schema.verifications,
        jwks: schema.jwks,
        oauthClient: schema.oauthClients,
        oauthResource: schema.oauthResources,
        oauthClientResource: schema.oauthClientResources,
        oauthRefreshToken: schema.oauthRefreshTokens,
        oauthAccessToken: schema.oauthAccessTokens,
        oauthConsent: schema.oauthConsents,
        oauthClientAssertion: schema.oauthClientAssertions,
      },
    }),
    // The JWT plugin's own session-to-JWT endpoint is not needed (it only signs MCP access tokens).
    disabledPaths: mcpOptions ? ["/token"] : [],
    rateLimit: { enabled: rateLimit?.enabled, customStorage: rateLimit?.storage },
    advanced: { database: { generateId: () => Bun.randomUUIDv7() }, ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] } },
    emailAndPassword: { enabled: true, minPasswordLength: 8 },
    // Google and Apple are added and removed at runtime from the settings center (see `syncSocialProviders`). Linking
    // keeps Better Auth's defaults: a provider account joins an existing user only when the provider reports the email
    // verified and the existing user's email is verified too, so a password sign-up made with someone else's email
    // cannot capture their Google or Apple sign-in.
    socialProviders: {},
    // Encrypt stored OAuth tokens at rest (Better Auth's decryptor leaves legacy plaintext rows readable).
    account: { encryptOAuthTokens: true },
    session: { additionalFields: { activeCommunityId: { type: "string", required: false, input: false } } },
    plugins: [
      magicLink({
        sendMagicLink: async ({ email, url }) => {
          const language = await languageForEmail(db, email, communitySlug);
          await signInEmail({ to: email, language, ...signInLinkEmail(language, url) });
        },
      }),
      // 6-digit codes: easier than links on mobile, where the mail app is not the browser.
      emailOTP({
        sendVerificationOTP: async ({ email, otp }) => {
          const language = await languageForEmail(db, email, communitySlug);
          await signInEmail({
            to: email,
            language,
            ...signInCodeEmail(language, otp),
            code: otp,
          });
        },
      }),
      expo(),
      // The app opens the web live room in an in-app browser signed in: a single-use token for its session (1 minute).
      oneTimeToken({ expiresIn: 1, storeToken: "hashed" }),
      ...(mcpOptions
        ? [
            jwt({ disableSettingJwtHeader: true }),
            mcp({
              resource: mcpOptions.resource,
              loginPage: mcpOptions.loginPage,
              consentPage: mcpOptions.consentPage,
              scopes: [...MCP_SCOPES],
              // RFC 7591: MCP clients register themselves (public clients use PKCE; S256 is the only method offered).
              allowDynamicClientRegistration: true,
              allowUnauthenticatedClientRegistration: true,
              grantTypes: ["authorization_code", "refresh_token"],
              accessTokenExpiresIn: 3600,
              refreshTokenExpiresIn: 30 * 24 * 3600,
              rateLimit: { register: { window: 60, max: 10 } },
              // Anyone may register (RFC 7591) and read clients; changing or deleting clients and resources is for instance admins.
              clientPrivileges: async ({ action, user }) => ["create", "read", "list"].includes(action) || (!!user && (await isInstanceAdmin(user.id))),
              resourcePrivileges: async ({ action, user }) => action === "read" || (!!user && (await isInstanceAdmin(user.id))),
            }),
          ]
        : []),
    ],
    hooks: {
      // Only admins may grant admin:* scopes: the consent request is refused for anyone else.
      before: createAuthMiddleware(async (ctx) => {
        // Google uses the browser flow only (no ID-token sign-in); native iOS Apple ID-token sign-in must carry a nonce
        // so a stolen ID token cannot be replayed without the original nonce (issue #55).
        if ((ctx.path === "/sign-in/social" || ctx.path === "/link-social") && ctx.body?.idToken) {
          if (ctx.body.provider === "google") {
            throw new APIError("BAD_REQUEST", { message: "ID token sign-in is not supported for Google", code: "ID_TOKEN_NOT_SUPPORTED" });
          }
          if (ctx.body.provider === "apple") {
            const nonce = typeof ctx.body.idToken === "object" ? (ctx.body.idToken as { nonce?: unknown }).nonce : undefined;
            if (typeof nonce !== "string" || !nonce.trim()) {
              throw new APIError("BAD_REQUEST", { message: "Apple ID token sign-in requires a nonce", code: "INVALID_TOKEN" });
            }
          }
          return;
        }
        // The app's OAuth proxy is a blind redirect with a state cookie (issue #52): only Google's and Apple's own
        // authorization endpoints may be reached through it.
        if (ctx.path === "/expo-authorization-proxy") {
          const target = (() => {
            try {
              return new URL(String(ctx.query?.authorizationURL ?? ""));
            } catch {
              return null;
            }
          })();
          if (!target || target.protocol !== "https:" || !AUTHORIZATION_HOSTS.includes(target.hostname)) {
            throw new APIError("BAD_REQUEST", { message: "Unsupported authorization URL", code: "BAD_AUTHORIZATION_URL" });
          }
          return;
        }
        // Desktop MCP clients (Claude Code, MCP Inspector, …) register loopback redirect URIs without saying they are
        // native apps (RFC 8252); Better Auth treats them as web clients, which may not use http://localhost.
        if (ctx.path === "/oauth2/register" && ctx.body && !ctx.body.application_type) {
          const uris: unknown = ctx.body.redirect_uris;
          const loopback = (u: string) => /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(u);
          if (Array.isArray(uris) && uris.length && uris.every((u) => typeof u === "string" && loopback(u))) {
            return { context: { body: { ...ctx.body, application_type: "native" } } };
          }
          return;
        }
        if (ctx.path !== "/oauth2/consent" || !ctx.body?.accept) return;
        // An empty or missing `scope` accepts everything originally requested, so fall back to the signed request's scope;
        // when neither says what is granted, treat it as possibly admin.
        const requested = String(ctx.body.scope || new URLSearchParams(String(ctx.body.oauth_query ?? "")).get("scope") || "");
        if (requested && !requested.split(/\s+/).some((s) => s.startsWith("admin:"))) return;
        const found = await getSessionFromCtx(ctx);
        if (!found) throw new APIError("UNAUTHORIZED", { message: "Sign in first" });
        // Admin scopes reach instance settings: only admins of the deployment's community may grant them.
        if (!(await isInstanceAdmin(found.user.id))) {
          throw new APIError("FORBIDDEN", { error: "access_denied", error_description: "Only admins can grant admin scopes", message: "Only admins can grant admin scopes" });
        }
      }),
      // The one-time-token exchange sets a 7-day cookie whatever the session; a not-remembered session (the guest
      // checkout's one-day sign-in) gets a browser-session cookie and `dont_remember` instead, as a sign-in would.
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/one-time-token/verify") return;
        const returned = ctx.context.returned as { session?: { createdAt: Date; expiresAt: Date; token: string }; user?: unknown } | undefined;
        if (!returned?.session || !returned.user || !isShortSession(returned.session)) return;
        const headers = ctx.context.responseHeaders;
        if (headers) {
          const kept = headers.getSetCookie().filter((c) => !/^(?:__Secure-)?[^=]*\.session_(?:token|data)=/.test(c));
          headers.delete("set-cookie");
          for (const c of kept) headers.append("set-cookie", c);
        }
        await setSessionCookie(ctx, returned as never, true);
      }),
    },
    databaseHooks: {
      session: {
        update: {
          // Refreshing a not-remembered session keeps its expiry: a client dropping the `dont_remember` cookie cannot
          // turn the one-day guest-checkout sign-in into a rolling session.
          before: async (data, context) => {
            const current = context?.context?.session?.session;
            if (!data.expiresAt || !isShortSession(current)) return;
            return { data: { ...data, expiresAt: new Date(current!.expiresAt) } };
          },
        },
      },
      user: {
        update: {
          // Verifying the email (magic link, code) proves who owns the account: every session made before, such as a
          // guest checkout's sign-in by whoever typed this email at Stripe, is revoked; the verifying session stays.
          before: async (data, context) => {
            if (data.emailVerified === true && context) verifying.set(context, new Date());
          },
          after: async (user, context) => {
            const since = context && verifying.get(context);
            if (!since || !user?.emailVerified) return;
            verifying.delete(context);
            const current = context.context?.session?.session;
            await db
              .delete(schema.sessions)
              .where(and(eq(schema.sessions.userId, user.id), lt(schema.sessions.createdAt, since), current?.userId === user.id ? ne(schema.sessions.id, current.id) : undefined));
          },
        },
        create: {
          // Invite-only communities, and every community while the site is in waitlist mode, accept new accounts only for
          // invited (or imported) emails and the bootstrap admin, or with a working invite link (in waitlist mode a waitlist
          // invitation also counts without the link's cookie, once the account's email is verified).
          before: async (user, context) => {
            const community = await defaultCommunity(db, communitySlug);
            // A banned member's email stays on their profile: it cannot be used for a new account (or a new application).
            const [banned] = await db
              .select({ id: schema.actors.id })
              .from(schema.actors)
              .where(and(eq(schema.actors.communityId, community.id), eq(schema.actors.email, user.email.toLowerCase()), eq(schema.actors.status, "banned")));
            if (banned) throw new APIError("FORBIDDEN", { message: "This email has been removed from the community", code: "EMAIL_REMOVED" });
            // A member already waits for this email (the ADMIN_EMAIL admin, an invited or imported member): only a verified
            // email may claim it, so an unverified sign-up (a password, or a Google / Apple account whose email the
            // provider does not report as verified) is refused and the owner signs in with a link or code.
            const [waiting] = user.emailVerified
              ? []
              : await db
                  .select({ id: schema.actors.id })
                  .from(schema.actors)
                  .where(and(eq(schema.actors.communityId, community.id), eq(schema.actors.email, user.email.toLowerCase()), isNull(schema.actors.userId)));
            if (waiting) throw new APIError("FORBIDDEN", { message: "Sign in with a link or code sent to this email to claim your profile", code: "EMAIL_VERIFICATION_REQUIRED" });
            const waitlist = (await launchModeOf(settings)) === "waitlist";
            if (community.joinPolicy !== "invite" && !waitlist) return;
            const email = user.email.toLowerCase();
            const token = inviteTokenOf(context?.headers ?? context?.request?.headers);
            if (token && (await isUsableInvite(db, community.id, token, email))) return;
            const [invited] = await db
              .select({ id: schema.actors.id })
              .from(schema.actors)
              .where(and(eq(schema.actors.communityId, community.id), eq(schema.actors.email, email), isNull(schema.actors.userId)));
            if (invited) return;
            // Without the link itself, the invitation counts only for an address the person has proven they own.
            if (waitlist && user.emailVerified && (await hasWaitlistInvitation(db, community.id, email))) return;
            if (waitlist) throw new APIError("FORBIDDEN", { message: "New sign-ups need a waitlist invitation", code: "WAITLIST_ONLY" });
            throw new APIError("FORBIDDEN", { message: "This community is invite-only", code: "INVITE_ONLY" });
          },
          // Every new account becomes a member of the community (pending when joining needs approval). A verified one
          // (link, code, Google or Apple with a verified email) claims a pre-created member with its email; unverified
          // ones never get here for such an email.
          // The person's waitlist entry, if any, is marked joined.
          after: async (user) => {
            const community = await defaultCommunity(db, communitySlug);
            await ensureMember(db, { id: user.id, name: user.name, email: user.email, image: user.image ?? null }, community);
            await markWaitlistJoined(db, { communityId: community.id, email: user.email, userId: user.id });
          },
        },
      },
    },
  });
  /**
   * Keeps Better Auth's provider list in step with the settings center: rebuilt in place (the list is shared by every
   * request) when the credentials change, which includes Apple's client secret being re-minted daily. Settings are
   * cached for a few seconds, so this costs nothing on most requests.
   */
  let socialFingerprint = "";
  const syncSocialProviders = async () => {
    const config = await socialSignInConfig(settings);
    const fingerprint = createHash("sha256").update(JSON.stringify(config)).digest("base64url");
    if (fingerprint === socialFingerprint) return;
    const context = await auth.$context;
    const list = context.socialProviders as unknown[];
    const next: unknown[] = [];
    if (config.google) next.push(google({ clientId: config.google.clientId, clientSecret: config.google.clientSecret, prompt: "select_account", disableIdTokenSignIn: true }));
    if (config.apple) {
      const { clientId, clientSecret, bundleId } = config.apple;
      // The web flow's ID tokens are for the Services ID, the iOS app's for its bundle ID.
      const audience = [clientId, bundleId].filter((a): a is string => !!a);
      next.push(apple({ clientId: clientId ?? bundleId!, clientSecret: clientSecret ?? "", audience, ...(bundleId ? { appBundleIdentifier: bundleId } : {}) }));
    }
    list.splice(0, list.length, ...next);
    socialFingerprint = fingerprint;
  };
  const betterAuthHandler = auth.handler;
  const handler = async (request: Request) => {
    try {
      await syncSocialProviders();
    } catch (error) {
      console.error("[auth] could not load Google / Apple sign-in settings", error);
    }
    const store: { error?: unknown } = {};
    const response = await delivery.run(store, () => betterAuthHandler(request));
    if (!store.error) return response;
    console.error("[email] sign-in email not sent", store.error);
    return Response.json(EMAIL_NOT_SENT, { status: 503 });
  };
  /**
   * Signs a user in from a server-side flow (the page after a guest checkout): a new session for the user and a
   * single-use one-time token (hashed at rest, valid 1 minute) for it, which the browser exchanges at
   * `POST /api/auth/one-time-token/verify` for the session cookie, like the app's live-room hand-off.
   */
  const issueSignInToken = async (userId: string) => {
    const context = await auth.$context;
    // A one-day session (not "remember me"): the claim proves payment, not ownership of the email.
    const session = await context.internalAdapter.createSession(userId, true);
    if (!session) throw new Error("Could not create a session");
    const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
    const hashed = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))).toString("base64url");
    await context.internalAdapter.createVerificationValue({ identifier: `one-time-token:${hashed}`, value: session.token, expiresAt: new Date(Date.now() + 60_000) });
    return token;
  };
  /**
   * Verifies an MCP access token (a JWT signed with this server's keys): issuer, audience = the `/mcp` resource, expiry.
   * Returns its claims, or the 401 response with `WWW-Authenticate: Bearer resource_metadata=…` (RFC 9728) that sends
   * MCP clients into the OAuth flow.
   */
  const mcpChallenge = (message: string) => {
    if (!mcpOptions) return Response.json({ code: "UNAUTHORIZED", message: "Missing or invalid credentials" }, { status: 401 });
    const error = createResourceServerChallenge(new APIError("UNAUTHORIZED", { message }), mcpOptions.resource, { challengeScopes: ["community:read", "admin:read"] })!;
    const headers = new Headers(error.headers as Record<string, string>);
    headers.set("content-type", "application/json");
    return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }), { status: 401, headers });
  };
  const verifyMcpToken = async (request: Request): Promise<{ claims: Record<string, unknown> } | { response: Response }> => {
    const challenge = (message: string) => ({ response: mcpChallenge(message) });
    const token = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token || !mcpOptions) return challenge("Authorization required");
    try {
      const claims = await verifyJwsAccessToken(token, {
        jwksFetch: async () => (await auth.api.getJwks()) as never,
        jwksCacheKey: auth,
        verifyOptions: { issuer: `${baseURL}/api/auth`, audience: mcpOptions.resource },
      });
      return { claims: claims as Record<string, unknown> };
    } catch {
      return challenge("Invalid or expired access token");
    }
  };

  /**
   * An account whose email counts as verified, for seeds and the admin CLI (an operator vouches for the address). It
   * goes through the same user hooks as a sign-up (invite-only and waitlist checks, banned emails, joining the
   * community and claiming a pre-created member with the email, like a magic-link sign-in). Without a password the
   * person signs in with an emailed code or link; with one, also with the password. Never exposed over HTTP.
   */
  const createVerifiedLogin = async (input: { email: string; name: string; password?: string }) => {
    const context = await auth.$context;
    const user = await context.internalAdapter.createUser({ email: input.email.toLowerCase(), name: input.name, emailVerified: true }, { method: "email-password" } as never);
    if (input.password) await context.internalAdapter.linkAccount({ userId: user.id, providerId: "credential", accountId: user.id, password: await context.password.hash(input.password) });
    return user;
  };

  return Object.assign(auth, {
    createVerifiedLogin,
    /**
     * Better Auth's handler, except that sign-in mail that could not be sent answers 503 `EMAIL_NOT_SENT`, and Google /
     * Apple follow the settings center.
     */
    handler,
    /** Loads Google / Apple from the settings now (the handler does this itself; for `auth.api` calls and tests). */
    syncSocialProviders,
    issueSignInToken,
    verifyMcpToken,
    /** The 401 answer with `WWW-Authenticate: Bearer resource_metadata=…` for `/mcp`. */
    mcpChallenge,
    /** RFC 8414 / OIDC discovery documents, served at the root by the API (the issuer is `<baseURL>/api/auth`). */
    authServerMetadata: mcpOptions ? oauthProviderAuthServerMetadata(auth as never) : null,
    openIdConfiguration: mcpOptions ? oauthProviderOpenIdConfigMetadata(auth as never) : null,
    mcpResource: mcpOptions?.resource ?? null,
    sendEmail,
    /** The member an OAuth access token acts as: in the deployment's community, else their oldest usable one; no session writes. */
    memberForUser: async (userId: string) => {
      const community = await defaultCommunity(db, communitySlug);
      const rows = await db
        .select()
        .from(schema.actors)
        .where(and(eq(schema.actors.userId, userId), inArray(schema.actors.status, ["active", "pending", "banned"])))
        .orderBy(asc(schema.actors.createdAt));
      return rows.find((a) => a.communityId === community.id) ?? rows.find((a) => a.status !== "banned") ?? rows[0] ?? null;
    },
    /** The member (actor) a signed-in session acts as, in its active community (see `sessionMember`). */
    memberFor: (session: { id: string; activeCommunityId?: string | null }, user: SessionUser) => sessionMember(db, session, user, communitySlug),
  });
}

export type Auth = ReturnType<typeof createAuth>;
