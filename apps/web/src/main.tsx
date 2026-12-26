import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { Trans } from "@lingui/react/macro";
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { followSavedTimeZone } from "@terminus/client";
import { StrictMode, useCallback, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { ErrorState, NotFound } from "./components/ui/states";
import { orpc } from "./lib/api";
import { activateLocale, initialLocale, useLocale } from "./lib/i18n";
import { routeTree } from "./routeTree.gen";
import "./styles.css";

// An expired session sends the user back to sign in; someone awaiting approval or banned goes to the pending screen.
const onError = (error: unknown) => {
  if ((error as { status?: number }).status === 401) {
    queryClient.clear();
    const here = router.state.location.href;
    router.navigate({ to: "/login", search: here.startsWith("/login") || here === "/" ? {} : { redirect: here } });
  }
  const code = (error as { code?: string }).code;
  if (code === "PENDING_APPROVAL" || code === "BANNED") router.navigate({ to: "/pending" });
};
const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: { queries: { staleTime: 30_000, retry: (count, error) => ![401, 403].includes((error as { status?: number }).status ?? 0) && count < 2 } },
});
// Every date and time on screen is in the member's saved zone (`me.timezone`).
followSavedTimeZone(queryClient, orpc.me.get.queryKey());
const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
  // Another post, lesson or space is another page: nothing typed, chosen or open on the last one comes along.
  defaultRemountDeps: ({ params }) => params,
  // Unknown paths: the app's own 404 rather than the router's bare "Not Found".
  defaultNotFoundComponent: () => (
    <div className="mx-auto max-w-md px-4">
      <NotFound />
    </div>
  ),
  // A route that fails to load (offline, server down): the app's error state with a retry, not the router's bare English text.
  defaultErrorComponent: ({ error, reset }) => <RouteError error={error} reset={reset} />,
});

function RouteError({ error, reset }: { error: unknown; reset: () => void }) {
  const retry = useCallback(() => {
    reset();
    void router.invalidate();
  }, [reset]);
  useEffect(() => {
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [retry]);
  return (
    <div className="mx-auto max-w-md px-4 py-16">
      <ErrorState error={error} onRetry={retry} />
      {/* A phone's detail screen has no header or tabs to leave by. */}
      <a href="/" className="mx-auto mt-2 flex min-h-11 w-fit items-center px-3 text-sm font-medium text-primary hover:underline">
        <Trans>Home</Trans>
      </a>
    </div>
  );
}

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

/** Re-renders the whole app when the language changes (dates and words computed outside Lingui hooks included). */
function LocaleRoot() {
  const locale = useLocale();
  // Labels the API translates (notification types, reactions, levels) are refetched in the new language.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else void queryClient.invalidateQueries();
  }, [locale]);
  return <RouterProvider key={locale} router={router} />;
}

/** No catalog at all (even English failed twice): plain HTML, no i18n. */
function renderLoadFailure(root: HTMLElement) {
  root.replaceChildren();
  const p = document.createElement("p");
  p.textContent = "Couldn't load the page. 页面加载失败。";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Reload";
  button.addEventListener("click", () => location.reload());
  root.append(p, button);
}

// The first paint is already in the person's language: the catalog loads before rendering. activateLocale retries
// once, then English; if English fails too, a plain error with Reload still paints (never a blank page).
const rootEl = document.getElementById("root")!;
void activateLocale(initialLocale())
  .then(() => {
    createRoot(rootEl).render(
      <StrictMode>
        <I18nProvider i18n={i18n}>
          <QueryClientProvider client={queryClient}>
            <LocaleRoot />
          </QueryClientProvider>
        </I18nProvider>
      </StrictMode>,
    );
  })
  .catch(() => renderLoadFailure(rootEl));

// Fetch every page's code once the app is idle, so moving between pages offline shows the page's own error state
// instead of a failed chunk download reloading into the browser's offline page.
const loadAllRoutes = () => Object.values(router.routesById).forEach((route) => void router.loadRouteChunk(route)?.catch(() => {}));
if ("requestIdleCallback" in window) requestIdleCallback(loadAllRoutes, { timeout: 5000 });
else setTimeout(loadAllRoutes, 3000);

// Offline shell (public/sw.js): production builds only, so dev HMR is never intercepted. Once it is in charge,
// the page hands it the files it loaded so the next reload works without a network.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js")
      .then(() => navigator.serviceWorker.ready)
      .then((reg) => {
        const urls = performance.getEntriesByType("resource").map((e) => e.name);
        reg.active?.postMessage({ type: "cache-assets", urls });
        // Route chunks are fetched when the app is idle (above): send those as well.
        setTimeout(() => reg.active?.postMessage({ type: "cache-assets", urls: performance.getEntriesByType("resource").map((e) => e.name) }), 8000);
        // A tab left open for days only checks for a new sw.js on navigation; also check when it comes back
        // into view, at most once an hour.
        let checkedAt = Date.now();
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState !== "visible" || Date.now() - checkedAt < 60 * 60 * 1000) return;
          checkedAt = Date.now();
          reg.update().catch(() => {});
        });
      })
      .catch(() => {});
  });
}
