import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { LOCALE_NAMES, LOCALES, usesSpaces, type Locale } from "@terminus/i18n";
import { ChevronDown, Globe } from "lucide-react";
import type { ReactNode } from "react";
import { today } from "@terminus/client";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/api";
import { brand } from "@/lib/brand";
import { publicApi, publicKeys } from "@/lib/commerce";
import { chooseLocale, useLocale } from "@/lib/i18n";
import { firstChar } from "@/lib/utils";

/** A text link on public pages: the accent link colour (the brighter brand blue in dark mode), underlined on hover and focus. */
export const textLink = "text-accent-foreground underline-offset-4 hover:underline focus-visible:underline dark:text-primary";
/** A footer link: the same muted text in light and dark mode, underlined on hover and focus. */
export const quietLink = "rounded-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
/** An inline text link (refund policy, "sign in to buy", breadcrumb): the link colour with a persistent underline 3px below and a focus outline, so it never reads as plain text. */
export const inlineLink = "rounded-sm text-accent-foreground underline decoration-1 underline-offset-[3px] hover:decoration-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:text-primary";

/** The brand mark: the logo when there is one, else the first letter on the accent colour. */
export function BrandMark({ className = "size-8" }: { className?: string }) {
  return brand.logoUrl ? (
    <img src={brand.logoUrl} alt="" className={`${className} rounded-lg object-cover`} />
  ) : (
    <span className={`${className} flex items-center justify-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground`} aria-hidden>
      {firstChar(brand.name)}
    </span>
  );
}

/**
 * The language picker on public pages: a native select (every language in its own words) under a globe button, the
 * language's name beside the globe from sm up. Choosing one remembers it (cookie) and puts `?lang=` in the address so the
 * page can be shared in that language.
 */
export function LanguageSelect() {
  const { t } = useLingui();
  const locale = useLocale();
  const navigate = useNavigate();
  const choose = async (next: Locale) => {
    // The address only names a language that actually loaded.
    if (await chooseLocale(next)) void navigate({ to: ".", search: (prev: Record<string, unknown>) => ({ ...prev, lang: next }), replace: true });
  };
  return (
    <label className="relative flex h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-md px-2 text-sm text-muted-foreground focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background hover:bg-muted sm:px-2.5">
      <Globe className="size-4 shrink-0" aria-hidden />
      <span className="hidden whitespace-nowrap sm:inline">{LOCALE_NAMES[locale]}</span>
      <ChevronDown className="hidden size-3.5 shrink-0 sm:block" aria-hidden />
      <select
        aria-label={t`Language`}
        value={locale}
        onChange={(e) => void choose(e.target.value as Locale)}
        className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0"
      >
        {LOCALES.map((l) => (
          <option key={l} value={l} lang={l}>
            {LOCALE_NAMES[l]}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * Chrome for pages visitors see without signing in (landing, /learn, sales pages, purchase success): a top bar with the
 * brand, courses, language and sign-in, and a footer with the legal links. `hideSignIn` drops the header's sign-in button
 * on pages whose own call to action is signing in (purchase success).
 */
export function PublicShell({ children, wide = false, hideSignIn = false }: { children: ReactNode; wide?: boolean; hideSignIn?: boolean }) {
  const locale = useLocale();
  const session = authClient.useSession();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const width = wide ? "max-w-[1120px]" : "max-w-[960px]";
  const signedIn = !!session.data;
  const here = pathname === "/" ? undefined : pathname;
  const inCourses = pathname === "/learn" || pathname.startsWith("/learn/");
  // The legal entity as written in Chinese for the Chinese languages, its English name for the others.
  const entity = (usesSpaces(locale) ? brand.legalEntityEn : brand.legalEntity) ?? brand.name;
  const year = today().slice(0, 4);
  // The footer links the group catalog only when there are public groups (none without the payment module).
  const groups = useQuery({ queryKey: publicKeys.groups, queryFn: () => publicApi.groups(), retry: false, staleTime: 5 * 60_000 });
  const hasGroups = (groups.data?.items.length ?? 0) > 0;
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/85">
        <div className={`mx-auto flex h-14 w-full items-center gap-2 px-4 sm:gap-3 ${width}`}>
          <Link to="/" className="flex min-w-0 items-center gap-2.5 font-heading text-body font-semibold">
            <BrandMark className="size-8 shrink-0" />
            <span className="truncate">{brand.name}</span>
          </Link>
          {/* Every control keeps a 44px hit area (the buttons extend theirs with ::after); phones get 4px gaps so longer words still fit at 375px. */}
          <nav className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
            {/* The current section (the catalog and every sales page) reads as selected: 600 weight, full-contrast text, a 2px underline. */}
            <Link
              to="/learn"
              aria-current={inCourses ? "page" : undefined}
              className={`flex h-11 min-w-11 items-center justify-center rounded-md px-2 text-sm whitespace-nowrap hover:bg-muted sm:px-3 ${inCourses ? "font-semibold text-foreground underline decoration-2 underline-offset-[6px]" : "font-medium text-foreground/85"}`}
            >
              <Trans>Courses</Trans>
            </Link>
            <LanguageSelect />
            {signedIn ? (
              <Button size="sm" className="relative h-9 whitespace-nowrap after:absolute after:-inset-1" nativeButton={false} render={<Link to="/courses" />}>
                <Trans>My courses</Trans>
              </Button>
            ) : (
              !hideSignIn && (
                <Button size="sm" variant="outline" className="relative h-9 whitespace-nowrap after:absolute after:-inset-1" nativeButton={false} render={<Link to="/login" search={{ redirect: here }} />}>
                  <Trans>Sign in</Trans>
                </Button>
              )
            )}
          </nav>
        </div>
      </header>
      <main className="flex-1">{children}</main>
      <footer className="border-t">
        <div className={`mx-auto flex w-full flex-col gap-3 px-4 py-8 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between ${width}`}>
          <p className="min-w-0">
            © {year} {entity}
          </p>
          <nav className="flex flex-wrap gap-x-5 gap-y-2">
            <Link to="/learn" className={quietLink}>
              <Trans>Courses</Trans>
            </Link>
            {hasGroups && (
              <Link to="/groups" className={quietLink}>
                <Trans>Groups</Trans>
              </Link>
            )}
            <Link to="/about" className={quietLink}>

              <Trans context="footer link">About</Trans>
            </Link>
            <Link to="/terms" className={quietLink}>
              <Trans context="footer link">Terms</Trans>
            </Link>
            <Link to="/privacy" className={quietLink}>
              <Trans context="footer link">Privacy</Trans>
            </Link>
            <Link to="/refund" className={quietLink}>
              <Trans>Refund policy</Trans>
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
