import { AlertCircle, Inbox, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { useCanGoBack, useRouter } from "@tanstack/react-router";
import { t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { errorMessage } from "@terminus/client";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * What an empty page offers: a button or link, or the reason there is nothing to offer. Leaving it out is a decision,
 * so it has to be written down.
 */
export type EmptyAction = { action: ReactElement; noAction?: never } | { action?: never; noAction: string };

/**
 * Empty, loading and error states (design system §5.1). Every empty state offers one thing to do right away;
 * loading uses skeletons shaped like the real layout (never a spinner) and turns into an error after 10 seconds;
 * errors say what happened and offer a retry.
 */

export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  className,
  compact,
}: EmptyAction & {
  icon?: LucideIcon;
  /** Says what is empty. No full stop. */
  title: string;
  description?: ReactNode;
  className?: string;
  /** Inside a card or panel: less padding. */
  compact?: boolean;
}) {
  return (
    <div className={cn("flex flex-col items-center text-center", compact ? "gap-3 px-4 py-8" : "gap-4 px-6 py-12", className)}>
      <Icon className="size-6 shrink-0 text-muted-foreground" aria-hidden />
      <div className="max-w-sm min-w-0 space-y-1 text-balance wrap-anywhere">
        <p className="text-h2 font-semibold">{title}</p>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry, title, className, compact }: { error?: unknown; onRetry?: () => void; title?: string; className?: string; compact?: boolean }) {
  const { t } = useLingui();
  const message = errorText(error);
  return (
    <div role="alert" className={cn("flex flex-col items-center gap-3 text-center", compact ? "px-4 py-6" : "rounded-xl border px-6 py-10", className)}>
      <span className="flex size-11 items-center justify-center rounded-xl bg-muted text-destructive">
        <AlertCircle className="size-5" aria-hidden />
      </span>
      <div className="max-w-sm min-w-0 space-y-1 wrap-anywhere">
        <p className="text-body font-semibold">{title ?? t`Couldn't load this`}</p>
        <p className="text-sm text-muted-foreground">{message}</p>
      </div>
      {onRetry && (
        <Button variant="outline" size="sm" className="max-shell:h-11" onClick={onRetry}>
          <Trans>Try again</Trans>
        </Button>
      )}
    </div>
  );
}

const errorText = (error: unknown) => {
  if (error === TIMEOUT) return t`No response after 10 seconds. The connection may be unstable.`;
  const status = (error as { status?: number } | undefined)?.status;
  if (status === 403) return t`You do not have permission to view this.`;
  if (status === 404) return t`This page couldn't be found. It may have been deleted.`;
  if (typeof navigator !== "undefined" && !navigator.onLine) return t`You are offline. We will retry once you are back online.`;
  return errorMessage(error);
};

const TIMEOUT = Symbol("timeout");

/** A post in a feed or a space: flat rows with a divider below 1024px, cards from 1024px. */
export const feedCardClass = "bg-transparent pt-5 pb-4 max-lg:mt-0! max-lg:border-b max-lg:border-border lg:rounded-xl lg:border lg:bg-card lg:px-5 lg:py-5";

/** A grey block that stands in for content while it loads. */
export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-md bg-foreground/10", className)} aria-hidden />;
}

/** Skeletons shaped like the page: post cards (feed, spaces), rows (lists, tables), or tiles (courses, events). */
export function SkeletonList({ variant = "rows", count = 3, className }: { variant?: "cards" | "rows" | "tiles"; count?: number; className?: string }) {
  const { t } = useLingui();
  const items = Array.from({ length: count }, (_, i) => i);
  return (
    <div
      className={cn(variant === "tiles" ? "grid gap-4 sm:grid-cols-2" : variant === "cards" ? "space-y-4 max-lg:space-y-0" : "divide-y overflow-hidden rounded-xl border bg-card", className)}
      aria-busy
      aria-label={t`Loading`}
    >
      {items.map((i) =>
        // Shaped like the post card: person first, then title and three lines, then the action row.
        variant === "cards" ? (
          <div key={i} className={feedCardClass}>
            <div className="flex items-center gap-2.5">
              <Skeleton className="size-9 rounded-full" />
              <div className="space-y-2">
                <Skeleton className="h-3.5 w-28" />
                <Skeleton className="h-3 w-44" />
              </div>
            </div>
            <Skeleton className="mt-4 h-5 w-3/4" />
            <Skeleton className="mt-4 h-3.5 w-full" />
            <Skeleton className="mt-2.5 h-3.5 w-full" />
            <Skeleton className="mt-2.5 h-3.5 w-2/3" />
            <div className="mt-3 flex h-11 items-center gap-8">
              <Skeleton className="h-4 w-8" />
              <Skeleton className="h-4 w-8" />
            </div>
          </div>
        ) : variant === "tiles" ? (
          <div key={i} className="space-y-3 rounded-xl border bg-card p-4">
            <Skeleton className="h-28 w-full rounded-lg" />
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-4 w-1/3" />
          </div>
        ) : (
          <div key={i} className="flex items-center gap-3 px-4 py-3.5">
            <Skeleton className="size-9 shrink-0 rounded-full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-3.5 w-2/3" />
            </div>
          </div>
        ),
      )}
    </div>
  );
}

/** True once `active` has stayed true for `ms` (loading for too long becomes an error). */
function useTookTooLong(active: boolean, ms = 10_000) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (!active) return;
    const t = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(t);
  }, [active, ms]);
  return late;
}

/**
 * The three states of a list page in one place: skeleton while loading (an error after 10 s, at once when offline), the
 * error with a retry, the empty state, then the content. Without `children` it is the not-ready state alone, for a page
 * that renders its own content once `data` is there.
 */
export function QueryState<T>({
  query,
  skeleton = <SkeletonList />,
  isEmpty,
  empty,
  compact,
  children,
}: {
  query: { data?: T; error: unknown; isPending: boolean; refetch: () => unknown; fetchStatus?: string };
  skeleton?: ReactNode;
  isEmpty?: (data: T) => boolean;
  empty?: ReactNode;
  /** The error inside a card, panel or dialog. */
  compact?: boolean;
  children?: (data: T) => ReactNode;
}) {
  const late = useTookTooLong(query.isPending);
  // Offline: the query waits for the network instead of failing, so say so now (it resumes by itself when back online).
  if (query.isPending && query.fetchStatus === "paused") return <ErrorState compact={compact} onRetry={() => query.refetch()} />;
  if (query.isPending) return late ? <ErrorState compact={compact} error={TIMEOUT} onRetry={() => query.refetch()} /> : <>{skeleton}</>;
  // Data wins over a later error: a failed next page is LoadMore's to retry, not a reason to drop the list.
  if (query.data === undefined) return <ErrorState compact={compact} error={query.error} onRetry={() => query.refetch()} />;
  if (empty && isEmpty?.(query.data)) return <>{empty}</>;
  return <>{children?.(query.data)}</>;
}

/** A message or comment that did not go out, kept in place with Resend / Delete (design system §5.1): your own words, on the left like everyone's. */
export function SendFailed({ text, error, onRetry, onDiscard, pending, className }: { text: string; error?: unknown; onRetry: () => void; onDiscard: () => void; pending?: boolean; className?: string }) {
  return (
    <div role="alert" className={cn("flex flex-col items-start gap-1", className)}>
      <p className="w-fit max-w-full rounded-xl border border-destructive/40 bg-accent px-3 py-1.5 text-body whitespace-pre-wrap wrap-anywhere">{text}</p>
      <p className="flex flex-wrap items-center gap-x-2 text-meta text-destructive">
        {/* The mark is part of the sentence, so it stays beside the first word on either side of the row. */}
        <span className="min-w-0 wrap-anywhere">
          <AlertCircle className="mr-1.5 inline size-3.5 align-[-0.125em]" aria-hidden />
          {error ? <Trans>Not sent: {errorText(error)}</Trans> : <Trans>Not sent</Trans>}
        </span>
        <span className="flex gap-2">
          <button type="button" className="min-h-6 font-medium underline underline-offset-2 disabled:opacity-50 max-shell:min-h-11 max-shell:min-w-11" disabled={pending} onClick={onRetry}>
            <Trans>Resend</Trans>
          </button>
          <button type="button" className="min-h-6 text-muted-foreground underline underline-offset-2 max-shell:min-h-11 max-shell:min-w-11" onClick={onDiscard}>
            <Trans>Delete</Trans>
          </button>
        </span>
      </p>
    </div>
  );
}

/** A plain 404: also what non-members get for secret spaces (no name, member count or way to ask). */
export function NotFound({ home = true }: { home?: boolean }) {
  const router = useRouter();
  const canGoBack = useCanGoBack();
  return (
    <div className="space-y-2 py-16 text-center">
      <h1 className="text-title">
        <Trans>Page not found</Trans>
      </h1>
      <p className="text-sm text-muted-foreground">
        <Trans>The link may be broken, or you may not have access.</Trans>
      </p>
      {home && (
        <p className="flex items-center justify-center gap-2 text-sm font-medium">
          {canGoBack && (
            <button type="button" className="min-h-11 px-3 text-primary hover:underline" onClick={() => router.history.back()}>
              <Trans>Go back</Trans>
            </button>
          )}
          <a href="/" className="inline-flex min-h-11 items-center px-3 text-primary hover:underline">
            <Trans>Home</Trans>
          </a>
        </p>
      )}
    </div>
  );
}

/** A detail page loading: a title, a line and two cards. */
export function PageSkeleton() {
  const { t } = useLingui();
  return (
    <div className="space-y-6" role="status" aria-busy aria-label={t`Loading`}>
      <div className="space-y-2">
        <Skeleton className="h-9 w-1/2" />
        <Skeleton className="h-4 w-2/3" />
      </div>
      <Skeleton className="h-40 rounded-xl" />
      <Skeleton className="h-24 rounded-xl" />
    </div>
  );
}
