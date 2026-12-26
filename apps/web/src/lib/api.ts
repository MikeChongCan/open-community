import { createClient } from "@terminus/client";
import { emailOTPClient, magicLinkClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

// Same origin in dev (Vite proxies /rpc and /api to the API), so the session cookie just works.
const auth = createAuthClient({ baseURL: window.location.origin, plugins: [magicLinkClient(), emailOTPClient()] });
/** Signing out is `signOut` in lib/sign-out.ts, which also removes this device's drafts; this client cannot do it. */
export const authClient: Omit<typeof auth, "signOut"> = auth;
/** For lib/sign-out.ts only. */
export const endServerSession = () => auth.signOut();

export const { client, orpc } = createClient({ baseUrl: window.location.origin });

/**
 * The API's error code (e.g. PENDING_APPROVAL, BANNED), if the error came from the API. Pages load by the id in their
 * address, so an id that does not even parse (a mangled link) is reported as NOT_FOUND, like one that is gone.
 */
export const errorCode = (error: unknown) => {
  const e = error as { code?: string; data?: { issues?: unknown } } | null;
  return e?.code === "BAD_REQUEST" && Array.isArray(e.data?.issues) ? "NOT_FOUND" : e?.code;
};

/** Gone, or not for this viewer: pages say so in their own words. Any other error gets a retry. */
export const isMissing = (error: unknown) => errorCode(error) === "NOT_FOUND" || errorCode(error) === "FORBIDDEN";

/** Lets signing up from an invite page get past invite-only (read by the server's sign-up hook). */
export const INVITE_COOKIE = "terminus_invite";
export const setInviteCookie = (token: string | null) => {
  document.cookie = token
    ? `${INVITE_COOKIE}=${encodeURIComponent(token)}; path=/; max-age=3600; samesite=lax`
    : `${INVITE_COOKIE}=; path=/; max-age=0`;
};
