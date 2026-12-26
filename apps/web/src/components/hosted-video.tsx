import { useQuery } from "@tanstack/react-query";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, type VideoHTMLAttributes } from "react";
import { orpc } from "@/lib/api";
import { ErrorState, Skeleton } from "@/components/ui/states";

/**
 * A hosted video (lesson uploads, imported videos). The address to play is asked from the API right before playing
 * (it checks access: paid courses only for buyers, free previews for everyone) and lasts about an hour; it is asked
 * again a few minutes before it expires. Stream's HLS plays natively where the browser can (Safari) and through
 * hls.js elsewhere; storage videos are the file itself.
 */
export function HostedVideo({ videoId, lessonId, label, ...video }: { videoId: string; lessonId?: string; label?: string | null } & VideoHTMLAttributes<HTMLVideoElement>) {
  const { t } = useLingui();
  const ref = useRef<HTMLVideoElement>(null);
  const playback = useQuery({
    ...orpc.videos.playback.queryOptions({ input: { videoId, lessonId } }),
    retry: (count, error) => count < 3 && (error as { code?: string }).code === "CONFLICT",
    retryDelay: 10_000,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    // Ask again five minutes before the address expires; the player keeps its position.
    refetchInterval: (q) => (q.state.data ? Math.max(60_000, new Date(q.state.data.expiresAt).getTime() - Date.now() - 300_000) : false),
  });
  const p = playback.data;

  useEffect(() => {
    const el = ref.current;
    if (!el || !p) return;
    const at = el.currentTime;
    const wasPlaying = !el.paused;
    const resume = () => {
      if (at > 0) el.currentTime = at;
      if (wasPlaying) void el.play().catch(() => {});
    };
    if (p.kind === "file" || el.canPlayType("application/vnd.apple.mpegurl")) {
      el.src = p.url;
      el.addEventListener("loadedmetadata", resume, { once: true });
      return;
    }
    let destroyed = false;
    let hls: { destroy(): void } | null = null;
    void import("hls.js").then(({ default: Hls }) => {
      if (destroyed || !Hls.isSupported()) {
        if (!destroyed) el.src = p.url;
        return;
      }
      const h = new Hls();
      h.loadSource(p.url);
      h.attachMedia(el);
      h.on(Hls.Events.MANIFEST_PARSED, resume);
      hls = h;
    });
    return () => {
      destroyed = true;
      hls?.destroy();
    };
  }, [p?.url, p?.kind]);

  if (playback.isError) {
    return (
      <div className="flex aspect-video w-full items-center justify-center rounded-xl bg-muted">
        <ErrorState compact error={playback.error} onRetry={() => playback.refetch()} />
      </div>
    );
  }
  return (
    <div className="relative">
      <video ref={ref} controls playsInline poster={p?.thumbnailUrl ?? undefined} aria-label={label ?? t`Video`} className="aspect-video w-full rounded-xl bg-black" {...video} />
      {!p && (
        <div className="absolute inset-0" role="status" aria-label={t`Loading video`}>
          <Skeleton className="size-full rounded-xl" />
        </div>
      )}
    </div>
  );
}
