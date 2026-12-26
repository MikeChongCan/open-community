import { Trans, useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";
import { AuthForm } from "@/components/auth-form";
import { LegalConsent } from "@/components/legal-page";
import { Skeleton } from "@/components/ui/states";
import { authClient } from "@/lib/api";

export const Route = createFileRoute("/oauth/login")({
  // Better Auth's signed authorization request (client_id, redirect_uri, scope, state, code_challenge, …, exp, sig).
  validateSearch: (search: Record<string, unknown>) => search,
  component: OAuthLogin,
});

/** The authorization request again, without the login-page signature, so Better Auth re-checks it with the new session. */
function continueAuthorize() {
  const params = new URLSearchParams(window.location.search);
  for (const key of ["exp", "sig", "ba_iat", "ba_pl", "ba_param", "prompt"]) params.delete(key);
  window.location.assign(`/api/auth/oauth2/authorize?${params}`);
}

/** OAuth login page: an app (an MCP client) asked to connect; sign in, then continue its authorization. */
function OAuthLogin() {
  const { t } = useLingui();
  const session = authClient.useSession();
  const signedIn = Boolean(session.data);
  useEffect(() => {
    if (signedIn) continueAuthorize();
  }, [signedIn]);

  return (
    <div className="mx-auto mt-24 max-w-sm p-6">
      {session.isPending || signedIn ? (
        <div className="space-y-3" role="status" aria-busy aria-label={t`Continuing authorization`}>
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-40 rounded-xl" />
        </div>
      ) : (
        <>
          <p className="mb-6 text-sm text-muted-foreground">
            <Trans>An app wants to connect to this community. Sign in to review and choose the permissions to grant.</Trans>
          </p>
          <AuthForm redirect={`/oauth/login${window.location.search}`} onDone={continueAuthorize} />
          <div className="mt-4">
            <LegalConsent />
          </div>
        </>
      )}
    </div>
  );
}
