import type { UseQueryResult } from "@tanstack/react-query";
import { AlertCircle, Inbox, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useCanGoBack, useRouter } from "@tanstack/react-router";
import { errorMessage } from "@terminus/client";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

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
}: {
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  /** The one thing to do now: a button or link. */
  action?: ReactNode;
  className?: string;
  /** Inside a card or panel: less padding, no border. */
  compact?: boolean;
}) {
  return (
    <div className={cn("flex flex-col items-center gap-3 text-center", compact ? "px-4 py-8" : "rounded-2xl border border-dashed px-6 py-12", className)}>
      <span className="flex size-11 items-center justify-center rounded-[12px] bg-muted text-muted-foreground">
        <Icon className="size-5" aria-hidden />
      </span>
      <div className="max-w-sm space-y-1">
        <p className="text-body font-semibold">{title}</p>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry, title = "没能加载出来", className, compact }: { error?: unknown; onRetry?: () => void; title?: string; className?: string; compact?: boolean }) {
  const message = errorText(error);
  return (
    <div role="alert" className={cn("flex flex-col items-center gap-3 text-center", compact ? "px-4 py-6" : "rounded-2xl border px-6 py-10", className)}>
      <span className="flex size-11 items-center justify-center rounded-[12px] bg-muted text-destructive">
        <AlertCircle className="size-5" aria-hidden />
      </span>
      <div className="max-w-sm space-y-1">
        <p className="text-body font-semibold">{title}</p>
        <p className="text-sm text-muted-foreground">{message}</p>
      </div>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          重试
        </Button>
      )}
    </div>
  );
}

const errorText = (error: unknown) => {
  if (error === TIMEOUT) return "等了 10 秒还没有回应，可能是网络不稳定。";
  const status = (error as { status?: number } | undefined)?.status;
  if (status === 403) return "你没有权限查看这里。";
  if (status === 404) return "找不到这个页面，可能已被删除。";
  if (typeof navigator !== "undefined" && !navigator.onLine) return "你现在离线了，联网后会自动重试。";
  return errorMessage(error);
};

const TIMEOUT = Symbol("timeout");

/** A grey block that stands in for content while it loads. */
export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-md bg-muted", className)} aria-hidden />;
}

/** Skeletons shaped like the page: post cards (feed, spaces), rows (lists, tables), or tiles (courses, events). */
export function SkeletonList({ variant = "rows", count = 3, className }: { variant?: "cards" | "rows" | "tiles"; count?: number; className?: string }) {
  const items = Array.from({ length: count }, (_, i) => i);
  return (
    <div className={cn(variant === "tiles" ? "grid gap-4 sm:grid-cols-2" : variant === "cards" ? "space-y-7" : "divide-y rounded-2xl border", className)} aria-busy aria-label="加载中">
      {items.map((i) =>
        variant === "cards" ? (
          <div key={i} className="space-y-4 rounded-2xl border px-7 py-6">
            <div className="flex items-center gap-3">
              <Skeleton className="size-9 rounded-full" />
              <Skeleton className="h-4 w-32" />
            </div>
            <Skeleton className="h-6 w-3/4" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : variant === "tiles" ? (
          <div key={i} className="space-y-3 rounded-2xl border p-4">
            <Skeleton className="h-28 w-full rounded-xl" />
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
 * The three states of a list page in one place: skeleton while loading (an error after 10 s), the error with a
 * retry, the empty state, then the content.
 */
export function QueryState<T>({
  query,
  skeleton = <SkeletonList />,
  isEmpty,
  empty,
  children,
}: {
  query: Pick<UseQueryResult<T>, "data" | "error" | "isPending" | "refetch"> & { fetchStatus?: UseQueryResult<T>["fetchStatus"] };
  skeleton?: ReactNode;
  isEmpty?: (data: T) => boolean;
  empty?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  const late = useTookTooLong(query.isPending);
  // Offline: the query waits for the network instead of failing, so say so now (it resumes by itself when back online).
  if (query.isPending && query.fetchStatus === "paused") return <ErrorState onRetry={() => query.refetch()} />;
  if (query.isPending) return late ? <ErrorState error={TIMEOUT} onRetry={() => query.refetch()} /> : <>{skeleton}</>;
  if (query.error || query.data === undefined) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  if (empty && isEmpty?.(query.data)) return <>{empty}</>;
  return <>{children(query.data)}</>;
}

/** A message or comment that did not go out, kept in place with 重发 / 删除 (design system §5.1). */
export function SendFailed({ text, error, onRetry, onDiscard, pending, className }: { text: string; error?: unknown; onRetry: () => void; onDiscard: () => void; pending?: boolean; className?: string }) {
  return (
    <div role="alert" className={cn("flex flex-col items-end gap-1", className)}>
      <p className="max-w-[80%] rounded-2xl rounded-br-md border border-destructive/40 bg-background px-3.5 py-2 text-body whitespace-pre-wrap opacity-80">{text}</p>
      <p className="flex items-center gap-2 text-xs text-destructive">
        <AlertCircle className="size-3.5" aria-hidden />
        发送失败{error ? `：${errorText(error)}` : ""}
        <button type="button" className="font-medium underline underline-offset-2 disabled:opacity-50" disabled={pending} onClick={onRetry}>
          重发
        </button>
        <button type="button" className="text-muted-foreground underline underline-offset-2" onClick={onDiscard}>
          删除
        </button>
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
      <h1 className="text-title">找不到这个页面</h1>
      <p className="text-sm text-muted-foreground">链接可能已失效，或者你没有访问权限。</p>
      {home && (
        <p className="flex items-center justify-center gap-4 text-sm font-medium">
          {canGoBack && (
            <button type="button" className="text-primary hover:underline" onClick={() => router.history.back()}>
              返回上一页
            </button>
          )}
          <a href="/" className="text-primary hover:underline">
            回到首页
          </a>
        </p>
      )}
    </div>
  );
}

/** A detail page loading: a title, a line and two cards. */
export function PageSkeleton() {
  return (
    <div className="space-y-6" aria-busy aria-label="加载中">
      <div className="space-y-2">
        <Skeleton className="h-9 w-1/2" />
        <Skeleton className="h-4 w-2/3" />
      </div>
      <Skeleton className="h-40 rounded-2xl" />
      <Skeleton className="h-24 rounded-2xl" />
    </div>
  );
}
