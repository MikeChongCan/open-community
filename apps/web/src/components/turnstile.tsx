import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import { siteInfoQuery, useSiteInfo } from "@/lib/waitlist";

type TurnstileApi = {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  execute: (id: string) => void;
  reset: (id: string) => void;
  remove: (id: string) => void;
};
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;
function loadTurnstile() {
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile did not load")));
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error("Turnstile did not load"));
    };
    document.head.append(script);
  });
  return loading;
}

/**
 * Cloudflare Turnstile for a public form, on deployments that have it. Render `captcha` inside the form (it shows only
 * when Cloudflare wants a click) and send `await captchaHeaders()` with each request: a token works once. When the
 * check cannot run there is no header, and the server's refusal says why.
 */
export function useCaptcha() {
  const queryClient = useQueryClient();
  const siteKey = useSiteInfo().data?.turnstileSiteKey;
  const container = useRef<HTMLDivElement | null>(null);
  const widget = useRef<string | null>(null);
  const settle = useRef<((token: string | null) => void) | null>(null);

  // Loaded ahead of the submit, so the person does not wait for the script.
  useEffect(() => {
    if (siteKey) loadTurnstile().catch(() => {});
  }, [siteKey]);
  // The widget lives and dies with its element: a form that switches views and back gets a new one.
  const attach = useCallback((el: HTMLDivElement | null) => {
    container.current = el;
    if (el) return;
    settle.current?.(null);
    settle.current = null;
    if (widget.current) window.turnstile?.remove(widget.current);
    widget.current = null;
  }, []);

  const captchaHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const key = (await queryClient.ensureQueryData(siteInfoQuery).catch(() => null))?.turnstileSiteKey;
    if (!key) return {};
    const api = await loadTurnstile().catch(() => null);
    if (!api || !container.current) return {};
    const done = (token: string | null) => {
      settle.current?.(token);
      settle.current = null;
    };
    done(null);
    const token = await new Promise<string | null>((resolve) => {
      settle.current = resolve;
      if (widget.current) api.reset(widget.current);
      else
        widget.current = api.render(container.current!, {
          sitekey: key,
          execution: "execute",
          appearance: "interaction-only",
          callback: (value: string) => done(value),
          "error-callback": () => (done(null), true),
          "timeout-callback": () => done(null),
        });
      api.execute(widget.current);
    });
    return token ? { "x-captcha-response": token } : {};
  }, [queryClient]);

  return { captcha: <div ref={attach} className="empty:hidden" />, captchaHeaders };
}
