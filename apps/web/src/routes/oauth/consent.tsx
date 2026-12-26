import type { MessageDescriptor } from "@lingui/core";
import { msg, t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Plug } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { authClient, orpc } from "@/lib/api";

export const Route = createFileRoute("/oauth/consent")({
  // Better Auth's signed authorization request (client_id, scope, redirect_uri, …, sig); posted back as oauth_query.
  validateSearch: (search: Record<string, unknown>) => search,
  component: OAuthConsent,
});

const SCOPES: Record<string, MessageDescriptor> = {
  openid: msg`Confirm who you are`,
  profile: msg`Your name and email`,
  email: msg`Your name and email`,
  offline_access: msg`Stay connected (refresh token)`,
  "community:read": msg`Read the community content you can see`,
  "community:write": msg`Post, comment and act as you`,
  "admin:read": msg`Read instance settings and admin data`,
  "admin:write": msg`Change instance settings (email, storage, payments, branding) and admin data`,
};

type PublicClient = { client_id: string; client_name?: string | null; client_uri?: string | null; logo_uri?: string | null };

const hostOf = (url: string | null) => {
  try {
    return url ? new URL(url).host : null;
  } catch {
    return url;
  }
};

/** OAuth consent: which app wants to connect, to where, and which scopes to grant (admin:* only for admins). */
function OAuthConsent() {
  const { t } = useLingui();
  const session = authClient.useSession();
  const params = new URLSearchParams(window.location.search);
  const clientId = params.get("client_id") ?? "";
  const requested = [...new Set((params.get("scope") ?? "").split(" ").filter(Boolean))];
  const redirectHost = hostOf(params.get("redirect_uri"));

  // Not signed in (the session expired): sign in first, then come back through the authorization request.
  useEffect(() => {
    if (!session.isPending && !session.data) window.location.replace(`/oauth/login${window.location.search}`);
  }, [session.isPending, session.data]);

  const client = useQuery({
    queryKey: ["oauth-public-client", clientId],
    enabled: Boolean(clientId),
    retry: false,
    queryFn: async (): Promise<PublicClient> => {
      const res = await fetch(`/api/auth/oauth2/public-client?client_id=${encodeURIComponent(clientId)}`, { credentials: "same-origin", headers: { accept: "application/json" } });
      if (!res.ok) throw new Error(await responseError(res));
      return res.json();
    },
  });
  // Not a member of the active community (or no community): treat as not an admin.
  const me = useQuery({ ...orpc.me.get.queryOptions(), retry: false, enabled: Boolean(session.data) });
  const isAdmin = me.data?.role === "admin";

  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const allowed = (s: string) => isAdmin || !s.startsWith("admin:");
  const required = (s: string) => s === "openid";
  const selected = requested.filter((s) => allowed(s) && (required(s) || !unchecked.has(s)));

  const decide = async (accept: boolean) => {
    setError(null);
    setSubmitting(accept ? "allow" : "deny");
    try {
      const res = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ accept, scope: selected.join(" "), oauth_query: window.location.search.slice(1) }),
      });
      if (!res.ok) throw new Error(await responseError(res));
      const body = (await res.json()) as { url?: string; redirect_uri?: string; uri?: string };
      const target = body.url ?? body.redirect_uri ?? body.uri;
      if (!target) throw new Error(t`The authorization service did not return a redirect address`);
      window.location.href = target;
    } catch (e) {
      setError((e as Error).message);
      setSubmitting(null);
    }
  };

  if (session.isPending || !session.data || (client.isPending && clientId) || me.isPending) {
    return (
      <Shell>
        <div className="space-y-3" role="status" aria-busy aria-label={t`Loading`}>
          <Skeleton className="h-10 w-2/3" />
          <Skeleton className="h-48 rounded-xl" />
        </div>
      </Shell>
    );
  }
  if (!clientId) {
    return (
      <Shell>
        <ErrorState title={t`Incomplete authorization request`} error={new Error(t`The client_id is missing. Go back to the app and connect again.`)} />
      </Shell>
    );
  }
  if (client.error) {
    return (
      <Shell>
        <ErrorState title={t`We couldn't find this app`} error={client.error} onRetry={() => client.refetch()} />
      </Shell>
    );
  }

  const name = client.data?.client_name || clientId;
  const logo = client.data?.logo_uri?.startsWith("https://") ? client.data.logo_uri : null;
  const hasAdmin = requested.some((s) => s.startsWith("admin:"));
  const userName = session.data.user.name || session.data.user.email;
  const userEmail = session.data.user.email;

  return (
    <Shell>
      <div className="space-y-6 rounded-xl border p-6">
        <div className="flex items-center gap-3">
          {logo ? (
            <img src={logo} alt="" className="size-12 rounded-xl border object-cover" />
          ) : (
            <span className="flex size-12 items-center justify-center rounded-xl bg-muted text-muted-foreground">
              <Plug className="size-6" />
            </span>
          )}
          <div className="min-w-0">
            <h1 className="text-h2 font-semibold break-words">
              <Trans>{name} wants to connect to your account</Trans>
            </h1>
            {client.data?.client_uri && (
              <a href={client.data.client_uri} target="_blank" rel="noreferrer" className="text-meta text-muted-foreground hover:underline">
                {client.data.client_uri}
              </a>
            )}
          </div>
        </div>

        <div className="space-y-1 text-sm">
          <p className="break-words">
            <Trans>
              Authorizing as <span className="font-medium">{userName}</span> ({userEmail}).
            </Trans>
          </p>
          {redirectHost && (
            <p className="text-muted-foreground">
              <Trans>
                After you authorize, you go to <code className="font-medium text-foreground">{redirectHost}</code>
              </Trans>
            </p>
          )}
        </div>

        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">
            <Trans>Requested permissions</Trans>
          </legend>
          {requested.map((s) => {
            const disabled = !allowed(s) || required(s);
            return (
              <label key={s} className={`flex items-start gap-3 rounded-lg border p-3 text-sm ${allowed(s) ? "" : "opacity-60"}`}>
                <input
                  type="checkbox"
                  className="mt-0.5"
                  disabled={disabled || submitting !== null}
                  checked={selected.includes(s)}
                  onChange={(e) =>
                    setUnchecked((u) => {
                      const next = new Set(u);
                      if (e.target.checked) next.delete(s);
                      else next.add(s);
                      return next;
                    })
                  }
                />
                <span className="min-w-0">
                  <span className="block">{SCOPES[s] ? t(SCOPES[s]) : s}</span>
                  <code className="text-meta text-muted-foreground">{s}</code>
                </span>
              </label>
            );
          })}
          {hasAdmin && !isAdmin && (
            <p className="text-meta text-muted-foreground">
              <Trans>Only admins can grant admin permissions.</Trans>
            </p>
          )}
        </fieldset>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
          <Button variant="outline" disabled={submitting !== null} onClick={() => decide(false)}>
            {submitting === "deny" ? <Trans>Denying…</Trans> : <Trans>Deny</Trans>}
          </Button>
          <Button disabled={submitting !== null || selected.length === 0} onClick={() => decide(true)}>
            {submitting === "allow" ? <Trans>Authorizing…</Trans> : <Trans>Allow</Trans>}
          </Button>
        </div>
      </div>
      <p className="mt-4 text-center text-meta text-muted-foreground">
        <Trans>Only authorize apps you trust. An admin can revoke access later in Connected apps.</Trans>
      </p>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto mt-16 max-w-md p-6">{children}</div>;
}

/** Better Auth answers with `{ message }` or OAuth's `{ error, error_description }`. */
async function responseError(res: Response) {
  const body = (await res.json().catch(() => null)) as { message?: string; error_description?: string; error?: string } | null;
  const status = res.status;
  return body?.message ?? body?.error_description ?? body?.error ?? t`Request failed (${status})`;
}
