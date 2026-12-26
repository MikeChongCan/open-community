import { Trans } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/api";
import { signOut } from "@/lib/sign-out";

export const Route = createFileRoute("/handoff")({
  component: Handoff,
  validateSearch: (search: Record<string, unknown>) => ({
    token: typeof search.token === "string" ? search.token : "",
    // Only the live page: a handoff link cannot send anyone elsewhere signed in.
    next: typeof search.next === "string" && /^\/events\/[0-9a-f-]{36}\/live(\?enter=true(&community=[0-9a-f-]{36})?)?$/i.test(search.next) ? search.next : "/",
  }),
});

type State = { step: "checking" } | { step: "confirm"; name: string; email: string } | { step: "failed" };

/**
 * The app opening the live page in its in-app browser: trades the app's single-use token for a session here. A link
 * can be crafted with someone else's token (login CSRF), so an existing session is never replaced and a new one is
 * shown by name before anything happens in it.
 */
function Handoff() {
  const { token, next } = Route.useSearch();
  const [state, setState] = useState<State>({ step: "checking" });
  const sent = useRef(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    void (async () => {
      const current = await authClient.getSession();
      if (current.data) return window.location.replace(next);
      const res = await fetch("/api/auth/one-time-token/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
      const session = res.ok ? await authClient.getSession() : null;
      if (!session?.data) return setState({ step: "failed" });
      setState({ step: "confirm", name: session.data.user.name, email: session.data.user.email });
    })();
  }, [token, next]);
  const notMe = async () => {
    if (!(await signOut())) return;
    // Not a page load: what signing out had to say stays on screen.
    queryClient.clear();
    void navigate({ to: "/login", search: { redirect: next }, replace: true });
  };
  const loginHref = `/login?redirect=${encodeURIComponent(next)}`;
  if (state.step === "confirm") {
    return (
      <div className="mx-auto max-w-sm space-y-4 p-8 text-center">
        <ConfirmIdentity name={state.name} email={state.email} />
        <div className="flex flex-wrap justify-center gap-2">
          <Button onClick={() => window.location.replace(next)}>
            <Trans>Continue</Trans>
          </Button>
          <Button variant="outline" onClick={notMe}>
            <Trans>Not me</Trans>
          </Button>
        </div>
      </div>
    );
  }
  return (
    <p className="p-8 text-center text-sm text-muted-foreground">
      {state.step === "failed" ? (
        <Trans>
          This link has expired. Open it again from the app, or <a href={loginHref} className="text-primary underline">sign in</a> to continue.
        </Trans>
      ) : (
        <Trans>Opening…</Trans>
      )}
    </p>
  );
}

function ConfirmIdentity({ name, email }: { name: string; email: string }) {
  return (
    <p className="text-body break-words">
      <Trans>
        You are entering the live room as <span className="font-semibold">{name}</span> ({email})
      </Trans>
    </p>
  );
}
