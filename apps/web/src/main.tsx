import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode, useCallback, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { ErrorState, NotFound } from "./components/ui/states";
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
const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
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
    </div>
  );
}

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);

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
