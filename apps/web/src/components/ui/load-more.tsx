import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import { Trans } from "@lingui/react/macro";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";

/**
 * The end of a paged list: scrolling it into view loads the next page, and the button does the same where observers
 * cannot (keyboard, assistive tech). Renders nothing once everything is loaded.
 */
export function LoadMore({ query, className }: { query: Pick<UseInfiniteQueryResult, "hasNextPage" | "isFetchingNextPage" | "isFetchNextPageError" | "fetchNextPage">; className?: string }) {
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = sentinel.current;
    // After a failed page the button retries; the observer would loop on it.
    if (!node || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && void fetchNextPage(), { rootMargin: "400px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  if (!hasNextPage) return null;
  return (
    <div ref={sentinel} className={className ?? "flex justify-center py-2"}>
      <Button variant="ghost" size="sm" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
        {isFetchingNextPage ? <Trans>Loading…</Trans> : isFetchNextPageError ? <Trans>Couldn't load. Tap to try again</Trans> : <Trans>Load more</Trans>}
      </Button>
    </div>
  );
}
