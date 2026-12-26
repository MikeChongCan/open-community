import { useLingui } from "@lingui/react/macro";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
import { Image } from "@/components/photo";
import { fileSource } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { PRESSED_OPACITY } from "@/lib/style";
import type { CommentPicture } from "@/lib/comment-sends";
import { Symbol } from "@/components/symbol";

const ios = process.env.EXPO_OS === "ios";

/** Thumbnails of the pictures going out with a comment; tap one to remove it. */
/** `wrap` lays them out in rows instead of a scrolling strip (inside a sheet, which gives a scroll view no height). */
export function CommentPictureStrip({ pictures, onRemove, inset = 0, wrap }: { pictures: CommentPicture[]; onRemove: (url: string) => void; inset?: number; wrap?: boolean }) {
  const c = useColors();
  const { t } = useLingui();
  if (pictures.length === 0) return null;
  const Row = wrap ? View : ScrollView;
  const rowProps = wrap ? { style: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 } } : { horizontal: true, showsHorizontalScrollIndicator: false, contentContainerStyle: { gap: 8, paddingLeft: inset }, keyboardShouldPersistTaps: "handled" as const };
  return (
    <Row {...rowProps}>
      {pictures.map((p) => (
        <Pressable
          key={p.url}
          accessibilityRole="button"
          accessibilityLabel={t`Remove picture`}
          android_ripple={{ color: c.systemFill }}
          onPress={() => {
            haptics.selection();
            onRemove(p.url);
          }}
        >
          <Image source={fileSource(p.url)} style={{ width: 64, height: 64, borderRadius: ios ? 12 : 8, backgroundColor: c.systemFill }} />
          <View style={{ position: "absolute", top: 4, right: 4, shadowColor: "#000", shadowOpacity: 0.4, shadowRadius: 2, shadowOffset: { width: 0, height: 0 } }}>
            <Symbol name="xmark.circle.fill" size={20} color="#fff" />
          </View>
        </Pressable>
      ))}
    </Row>
  );
}

/** The round attachment button left of the comment bar's field: separate 44×44 pt (48×48 dp Android) target, 18 pt symbol. */
export function PhotoButton({ busy, disabled, onPress }: { busy: boolean; disabled?: boolean; onPress: () => void }) {
  const c = useColors();
  const { t } = useLingui();
  const android = process.env.EXPO_OS === "android";
  const target = android ? 48 : 44;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t`Add picture`}
      accessibilityState={{ disabled: !!disabled, busy }}
      disabled={disabled || busy}
      onPress={() => {
        haptics.selection();
        onPress();
      }}
      android_ripple={android ? { color: `${c.label as string}1F`, borderless: true, radius: 22 } : undefined}
      style={{ width: target, height: target, alignItems: "center", justifyContent: "center" }}
    >
      {({ pressed }) => (
        <View style={{ width: target, height: target, borderRadius: target / 2, alignItems: "center", justifyContent: "center", backgroundColor: c.surfaceSecondary, opacity: pressed ? PRESSED_OPACITY : disabled ? 0.4 : 1 }}>
          {busy ? <ActivityIndicator size="small" color={c.secondaryLabel} /> : <Symbol name="photo" size={18} color={c.secondaryLabel} />}
        </View>
      )}
    </Pressable>
  );
}
