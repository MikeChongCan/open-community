import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { emailOTP } from "better-auth/plugins/email-otp";
import { magicLink } from "better-auth/plugins/magic-link";
import { oneTimeToken } from "better-auth/plugins/one-time-token";
import { expo } from "@better-auth/expo";
import { APIError } from "better-auth/api";
import { AsyncLocalStorage } from "node:async_hooks";
import { defaultCommunity, ensureMember, languageForEmail, isUsableInvite, logTransport, sessionMember, type EmailMessage, type SendEmail, type SessionUser } from "@terminus/core";
import { and, eq, isNull } from "drizzle-orm";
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
};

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

/** Answer of a sign-in request whose email (code or link) could not be sent; Better Auth itself only logs the failure. */
export const EMAIL_NOT_SENT = { code: "EMAIL_NOT_SENT", message: "邮件发送失败，请稍后重试" };

export function createAuth({ db, baseURL, secret, trustedOrigins, sendEmail = logEmail, communitySlug, rateLimit }: AuthOptions) {
  // Better Auth swallows errors thrown while sending sign-in mail and answers success; the request's store records them instead.
  const delivery = new AsyncLocalStorage<{ error?: unknown }>();
  const signInEmail = async (m: EmailMessage) => {
    try {
      await sendEmail(m);
    } catch (error) {
      const store = delivery.getStore();
      if (store) store.error = error;
      throw error;
    }
  };
  const auth = betterAuth({
    baseURL,
    basePath: "/api/auth",
    secret,
    trustedOrigins,
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user: schema.users, session: schema.sessions, account: schema.accounts, verification: schema.verifications },
    }),
    rateLimit: { enabled: rateLimit?.enabled, customStorage: rateLimit?.storage },
    advanced: { database: { generateId: () => Bun.randomUUIDv7() }, ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] } },
    emailAndPassword: { enabled: true, minPasswordLength: 8 },
    session: { additionalFields: { activeCommunityId: { type: "string", required: false, input: false } } },
    plugins: [
      magicLink({
        sendMagicLink: async ({ email, url }) => {
          const language = await languageForEmail(db, email, communitySlug);
          await signInEmail({ to: email, language, subject: language === "en" ? "Your sign-in link" : "你的登录链接", text: language === "en" ? `Click the link below to sign in. It works for 5 minutes.\n\nSign in: ${url}\n\nIf this wasn't you, you can ignore this email.` : `点击下面的链接登录，5 分钟内有效。\n\n点击登录：${url}\n\n如果不是你本人操作，忽略这封邮件即可。` });
        },
      }),
      // 6-digit codes: easier than links on mobile, where the mail app is not the browser.
      emailOTP({
        sendVerificationOTP: async ({ email, otp }) => {
          const language = await languageForEmail(db, email, communitySlug);
          await signInEmail({
            to: email,
            language,
            subject: language === "en" ? `Code ${otp}` : `验证码 ${otp}`,
            text: language === "en" ? `Your code (valid for 5 minutes):\n\n${otp}\n\nIf this wasn't you, you can ignore this email.` : `你的验证码（5 分钟内有效）：\n\n${otp}\n\n如果不是你本人操作，忽略这封邮件即可。`,
            code: otp,
          });
        },
      }),
      expo(),
      // The app opens the web live room in an in-app browser signed in: a single-use token for its session (1 minute).
      oneTimeToken({ expiresIn: 1, storeToken: "hashed" }),
    ],
    databaseHooks: {
      user: {
        create: {
          // Invite-only communities accept new accounts only for invited (or imported) emails, or with a working invite link.
          before: async (user, context) => {
            const community = await defaultCommunity(db, communitySlug);
            // A banned member's email stays on their profile: it cannot be used for a new account (or a new application).
            const [banned] = await db
              .select({ id: schema.actors.id })
              .from(schema.actors)
              .where(and(eq(schema.actors.communityId, community.id), eq(schema.actors.email, user.email.toLowerCase()), eq(schema.actors.status, "banned")));
            if (banned) throw new APIError("FORBIDDEN", { message: "This email has been removed from the community", code: "EMAIL_REMOVED" });
            if (community.joinPolicy !== "invite") return;
            const token = inviteTokenOf(context?.headers ?? context?.request?.headers);
            if (token && (await isUsableInvite(db, community.id, token))) return;
            const [invited] = await db
              .select({ id: schema.actors.id })
              .from(schema.actors)
              .where(and(eq(schema.actors.communityId, community.id), eq(schema.actors.email, user.email.toLowerCase()), isNull(schema.actors.userId)));
            if (!invited) throw new APIError("FORBIDDEN", { message: "This community is invite-only", code: "INVITE_ONLY" });
          },
          // Every new account becomes a member of the community (pending when joining needs approval).
          after: async (user) => {
            await ensureMember(db, { id: user.id, name: user.name, email: user.email, image: user.image ?? null }, await defaultCommunity(db, communitySlug));
          },
        },
      },
    },
  });
  const betterAuthHandler = auth.handler;
  const handler = async (request: Request) => {
    const store: { error?: unknown } = {};
    const response = await delivery.run(store, () => betterAuthHandler(request));
    if (!store.error) return response;
    console.error("[email] sign-in email not sent", store.error);
    return Response.json(EMAIL_NOT_SENT, { status: 503 });
  };
  return Object.assign(auth, {
    /** Better Auth's handler, except that sign-in mail that could not be sent answers 503 `EMAIL_NOT_SENT`. */
    handler,
    sendEmail,
    /** The member (actor) a signed-in session acts as, in its active community (see `sessionMember`). */
    memberFor: (session: { id: string; activeCommunityId?: string | null }, user: SessionUser) => sessionMember(db, session, user, communitySlug),
  });
}

export type Auth = ReturnType<typeof createAuth>;
