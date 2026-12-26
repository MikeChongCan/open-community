import { Image } from "expo-image";
import { Text, View } from "react-native";
import { Symbol } from "@/components/symbol";
import { fileSource } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { RADIUS } from "@/lib/style";

/** "4:07", "12:30", "1:02:03" for a length in seconds. */
export function formatDuration(totalSeconds: number) {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** A course's cover: full width by default (16:9 on detail, 2.4:1 on list cards) or a fixed width (lesson thumbs). */
export function CourseCover({ url, width, radius = 14, aspectRatio = 16 / 9, placeholder = true }: { url?: string | null; width?: number; radius?: number; aspectRatio?: number; placeholder?: boolean }) {
  const c = useColors();
  if (!url && !placeholder) return null;
  const style = { width: width ?? ("100%" as const), aspectRatio, borderRadius: radius, borderCurve: "continuous" as const, backgroundColor: c.surfaceSecondary, overflow: "hidden" as const };
  if (!url) {
    return (
      <View style={[style, { alignItems: "center", justifyContent: "center" }]}>
        <Symbol name="book.fill" size={width ? Math.round(width / 3) : 28} color={c.secondaryLabel} />
      </View>
    );
  }
  return <Image source={fileSource(url)} accessibilityIgnoresInvertColors contentFit="cover" transition={150} style={style} />;
}

/** A lesson's outline thumbnail (its own, else the course cover, else the placeholder) with its length over the corner. */
export function LessonThumb({ url, fallbackUrl, seconds, width = 72 }: { url?: string | null; fallbackUrl?: string | null; seconds?: number | null; width?: number }) {
  return (
    <View style={{ width }}>
      <CourseCover url={url ?? fallbackUrl} width={width} radius={6} />
      {!!seconds && (
        <View style={{ position: "absolute", right: 3, bottom: 3, borderRadius: RADIUS.label, paddingHorizontal: 4, backgroundColor: "rgba(0,0,0,0.65)" }}>
          <DurationText seconds={seconds} />
        </View>
      )}
    </View>
  );
}

function DurationText({ seconds }: { seconds: number }) {
  return <Text style={{ fontSize: 10, lineHeight: 14, fontWeight: "600", color: "#FFFFFF", fontVariant: ["tabular-nums"] }}>{formatDuration(seconds)}</Text>;
}
