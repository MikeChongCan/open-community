import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/api";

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
    await authClient.signOut();
    window.location.replace(`/login?redirect=${encodeURIComponent(next)}`);
  };
  if (state.step === "confirm") {
    return (
      <div className="mx-auto max-w-sm space-y-4 p-8 text-center">
        <p className="text-body">
          你将以 <span className="font-semibold">{state.name}</span>（{state.email}）的身份进入直播
        </p>
        <div className="flex justify-center gap-2">
          <Button onClick={() => window.location.replace(next)}>继续</Button>
          <Button variant="outline" onClick={notMe}>
            不是我
          </Button>
        </div>
      </div>
    );
  }
  return (
    <p className="p-8 text-center text-sm text-muted-foreground">
      {state.step === "failed" ? (
        <>
          链接已失效，请回到 App 重新打开，或<a href={`/login?redirect=${encodeURIComponent(next)}`} className="text-primary underline">登录</a>后继续。
        </>
      ) : (
        "正在打开…"
      )}
    </p>
  );
}
