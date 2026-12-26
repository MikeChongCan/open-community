import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { AuthForm } from "@/components/auth-form";
import { useCaptcha } from "@/components/turnstile";
import { Button } from "@/components/ui/button";
import { authClient, client, setInviteCookie } from "@/lib/api";
import { Skeleton, QueryState } from "@/components/ui/states";

export const Route = createFileRoute("/invite/$token")({ component: Invite });

type Preview = { valid: boolean; problem: "not_found" | "revoked" | "expired" | "used_up" | null; community: { name: string; logoUrl: string | null } | null };

const problems: Record<NonNullable<Preview["problem"]>, MessageDescriptor> = {
  not_found: msg`This invite link does not exist. Please check with an admin.`,
  revoked: msg`This invite link was revoked.`,
  expired: msg`This invite link has expired.`,
  used_up: msg`This invite link has been used the maximum number of times.`,
};

/** Joining through an invite link: sign in or sign up here, then the link is accepted (no approval needed). */
function Invite() {
  const { token } = Route.useParams();
  const { t } = useLingui();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const session = authClient.useSession();
  const preview = useQuery({
    queryKey: ["invite-preview", token],
    queryFn: async (): Promise<Preview> => (await fetch(`/api/public/invites/${encodeURIComponent(token)}`)).json(),
  });
  const { captcha, captchaHeaders } = useCaptcha();
  const accept = useMutation({
    mutationFn: async () => client.invites.accept({ token }, { context: { headers: await captchaHeaders() } }),
    onSuccess: async () => {
      setInviteCookie(null);
      queryClient.clear();
      navigate({ to: "/" });
    },
  });

  // The cookie lets a new account through invite-only sign-up; accepting happens once signed in.
  useEffect(() => {
    if (preview.data?.valid) setInviteCookie(token);
  }, [preview.data?.valid, token]);

  // A sign-in that leaves this page (Google, Apple, an email link) comes back here signed in; accept once without
  // another click. A failure stops the attempt (the manual button stays) instead of retrying in a loop. An in-page
  // sign-in fires both `AuthForm`'s onDone and this effect, so both go through the same guard.
  const autoAccepted = useRef(false);
  const acceptOnce = () => {
    if (autoAccepted.current) return;
    autoAccepted.current = true;
    accept.mutate();
  };
  const canAccept = !!session.data && !!preview.data?.valid;
  useEffect(() => {
    if (!canAccept) return;
    acceptOnce();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- acceptOnce only reads refs and the mutation
  }, [canAccept]);

  const name = preview.data?.community?.name ?? t`Community`;
  const email = session.data?.user.email;

  return (
    <div className="mx-auto mt-24 max-w-sm space-y-6 p-6">
      {!preview.data && <QueryState query={preview} skeleton={<Skeleton className="h-24 rounded-xl" />} />}
      {preview.data && !preview.data.valid && (
        <div className="space-y-2 rounded-xl border p-6">
          <h1 className="text-title">
            <Trans>Invite link unavailable</Trans>
          </h1>
          <p className="text-sm text-muted-foreground">{t(problems[preview.data.problem ?? "not_found"])}</p>
        </div>
      )}
      {preview.data?.valid && (
        <>
          <div className="space-y-1 rounded-xl border bg-sidebar p-4">
            <p className="text-sm text-muted-foreground">
              <Trans>You are invited to join</Trans>
            </p>
            <p className="font-heading text-h2 break-words">{name}</p>
            <p className="text-meta text-muted-foreground">
              <Trans>Joining with an invite link needs no approval.</Trans>
            </p>
          </div>
          {session.isPending ? null : session.data ? (
            <div className="space-y-3">
              <p className="text-sm break-words">
                <Trans>Signed in as {email}.</Trans>
              </p>
              {accept.error && <p className="text-sm text-destructive">{accept.error.message}</p>}
              <Button className="w-full" disabled={accept.isPending} onClick={() => accept.mutate()}>
                <Trans>Accept invite and enter</Trans>
              </Button>
            </div>
          ) : (
            // A full-page sign-in (Google, Apple, email link) comes back here, not to the home page.
            <AuthForm redirect={`/invite/${token}`} offerWaitlist={false} onDone={acceptOnce} />
          )}
          {captcha}
          {!session.data && accept.error && <p className="text-sm text-destructive">{accept.error.message}</p>}
        </>
      )}
    </div>
  );
}
