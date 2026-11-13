import { useEventListener } from "expo";
import { useFocusEffect } from "expo-router";
import { useVideoPlayer, VideoView } from "expo-video";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { fileSource } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { getPref, setPref } from "@/lib/prefs";

const ios = process.env.EXPO_OS === "ios";

/** YouTube, Vimeo and Bilibili pages are not media files: they open in their own app or the browser. */
export function isVideoPage(url: string) {
  return /^https?:\/\/([\w-]+\.)*(youtube\.com|youtu\.be|vimeo\.com|bilibili\.com)\//i.test(url);
}

/**
 * A lesson's video file, played in the app with the native controls (fullscreen, ±seek, speed). Like the web player it
 * reports how far it got every 10 points, on pause and at the end (which completes the lesson); the position is kept
 * on this device so reopening the lesson resumes there. A file the player cannot open falls back to `fallback`.
 */
export function LessonVideo({
  lessonId,
  blockId,
  url,
  title,
  watchedPercent,
  onProgress,
  needsLength,
  fallback,
}: {
  lessonId: string;
  blockId: string;
  url: string;
  title?: string | null;
  watchedPercent: number;
  /** `durationSeconds`: the length the player read (absent until it knows), which fills an empty lesson duration. */
  onProgress?: (percent: number, ended: boolean, durationSeconds?: number) => void;
  /** The lesson has no length yet: tell the server what the player reads as soon as the video is ready, even for a lesson already finished. */
  needsLength?: boolean;
  fallback: ReactNode;
}) {
  const c = useColors();
  const positionKey = `lesson-video.${lessonId}.${blockId}`;
  const player = useVideoPlayer(fileSource(url), (p) => {
    p.timeUpdateEventInterval = 1;
  });
  const [failed, setFailed] = useState(false);
  const sent = useRef(watchedPercent - (watchedPercent % 10));
  const position = useRef(0);
  const resumeAt = useRef<number | null>(null);
  const resumed = useRef(false);

  useEffect(() => {
    let live = true;
    void getPref(positionKey).then((v) => {
      if (live) resumeAt.current = Number(v) || 0;
    });
    return () => {
      live = false;
      if (position.current > 0) void setPref(positionKey, String(Math.floor(position.current)));
    };
  }, [positionKey]);

  // Leaving the screen (a pushed course page, a tab switch) pauses the video instead of playing it unseen.
  // Leaving by going back unmounts the screen too, and the player may already be released by then: pausing it throws.
  useFocusEffect(
    useCallback(
      () => () => {
        try {
          player.pause();
        } catch {}
      },
      [player],
    ),
  );

  const report = (ended: boolean) => {
    if (!onProgress) return;
    const d = player.duration;
    const length = d > 0 && Number.isFinite(d) ? Math.round(d) : undefined;
    if (ended) return onProgress(100, true, length);
    if (!d) return;
    const percent = Math.floor((position.current / d) * 100);
    if (percent > sent.current) {
      sent.current = percent;
      onProgress(percent, false, length);
    }
  };

  useEventListener(player, "statusChange", ({ status }) => {
    if (status === "error") setFailed(true);
    if (status === "readyToPlay" && !resumed.current) {
      resumed.current = true;
      if (needsLength && onProgress && player.duration > 0 && Number.isFinite(player.duration)) onProgress(Math.max(0, sent.current), false, Math.round(player.duration));
      const at = resumeAt.current ?? 0;
      if (at > 5 && at < player.duration - 5) player.currentTime = at;
    }
  });
  useEventListener(player, "timeUpdate", ({ currentTime }) => {
    position.current = currentTime;
    const d = player.duration;
    // Every 10 points is enough for the watch rule, as on the web.
    if (d && Math.floor((currentTime / d) * 100) >= sent.current + 10) report(false);
  });
  useEventListener(player, "playingChange", ({ isPlaying }) => {
    if (isPlaying) return;
    position.current = player.currentTime;
    report(false);
    void setPref(positionKey, String(Math.floor(position.current)));
  });
  useEventListener(player, "playToEnd", () => {
    position.current = 0;
    sent.current = 100; // the pause that follows the end must not report again
    void setPref(positionKey, "0");
    report(true);
  });

  if (failed) {
    return (
      <View style={{ gap: 8 }}>
        <Text accessibilityRole="alert" className={ios ? undefined : "text-sm text-muted-foreground"} style={ios ? { fontSize: 15, color: c.secondaryLabel } : undefined}>
          视频无法播放，可以在浏览器里打开：
        </Text>
        {fallback}
      </View>
    );
  }
  return (
    <View style={{ gap: 8 }}>
      {!!title && (
        <Text className={ios ? undefined : "font-medium text-foreground"} style={ios ? { fontSize: 17, fontWeight: "600", color: c.label } : undefined}>
          {title}
        </Text>
      )}
      <VideoView
        player={player}
        nativeControls
        contentFit="contain"
        fullscreenOptions={{ enable: true, orientation: "landscape" }}
        allowsPictureInPicture
        // Android: a TextureView, so the rounded corners clip the picture (a SurfaceView draws outside the clip).
        surfaceType="textureView"
        accessibilityLabel={title || "课时视频"}
        style={{ width: "100%", aspectRatio: 16 / 9, borderRadius: 12, borderCurve: "continuous", overflow: "hidden", backgroundColor: "#000" }}
      />
    </View>
  );
}
