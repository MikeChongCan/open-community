import { i18n } from "@lingui/core";
import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Outlet } from "@tanstack/react-router";
import { LOCALE_QUERY, matchLocale } from "@terminus/i18n";
import { useEffect } from "react";
import { ConfirmHost } from "@/components/ui/confirm-dialog";
import { Toaster } from "@/components/ui/toast";
import { chooseLocale } from "@/lib/i18n";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  // `?lang=` picks the language on any page (public links, hreflang alternates); every route inherits it.
  validateSearch: (search: Record<string, unknown>): { lang?: string } => (typeof search[LOCALE_QUERY] === "string" ? { lang: search[LOCALE_QUERY] } : {}),
  component: Root,
});

function Root() {
  const { lang } = Route.useSearch();
  // A new `?lang=` (a shared link, the public language picker, the legacy `?lang=zh`) switches and remembers the language.
  useEffect(() => {
    const locale = matchLocale(lang);
    if (locale && locale !== i18n.locale) void chooseLocale(locale);
  }, [lang]);
  return (
    <>
      <Outlet />
      <ConfirmHost />
      <Toaster />
    </>
  );
}
