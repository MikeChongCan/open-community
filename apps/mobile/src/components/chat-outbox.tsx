import { useLingui } from "@lingui/react/macro";
import { Pressable, Text, View } from "react-native";
import { Image } from "@/components/photo";
import { Symbol } from "@/components/symbol";
import { fileSource } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { useOutbox } from "@/lib/outbox-store";
import { RADIUS, RIPPLE } from "@/lib/style";
import { useM3 } from "@/lib/theme";

const ios = process.env.EXPO_OS === "ios";
const android = process.env.EXPO_OS === "android";

const pictureSources = (nodes: unknown[]) =>
  nodes.flatMap((n) => {
    const node = n as { type?: string; attrs?: { src?: unknown } };
    return node.type === "image" && typeof node.attrs?.src === "string" ? [node.attrs.src] : [];
  });

/**
 * My messages that have not reached the server yet, at the end of the conversation: a clock while they go; "Not sent"
 * with tap to try again, and Delete, when they could not.
 */
export function Outbox({ roomId, parentId }: { roomId: string; parentId?: string }) {
  const c = useColors();
  const m = useM3();
  const { t } = useLingui();
  const { items, sending, retry, discard } = useOutbox(roomId, parentId);
  if (!items.length) return null;
  return (
    <View style={{ gap: 8, paddingTop: 8 }}>
      {items.map((item) => {
        const going = sending(item);
        const pictures = pictureSources(item.nodes);
        return (
          <View key={item.id} style={{ alignItems: "flex-end", gap: 2 }}>
            <Pressable android_ripple={RIPPLE}
              accessibilityRole={going ? "text" : "button"}
              accessibilityLabel={`${item.text || t`Picture`}. ${going ? t`Sending` : t`Not sent. Tap to try again.`}`}
              disabled={going}
              onPress={() => {
                haptics.light();
                retry(item);
              }}
              style={{ maxWidth: "80%", gap: 4, alignItems: "flex-end" }}
            >
              {pictures.map((src) => (
                <Image key={src} source={fileSource(src)} style={{ width: 160, height: 120, borderRadius: RADIUS.container, backgroundColor: c.surfaceSecondary }} resizeMode="cover" />
              ))}
              {!!item.text && (
                <View style={{ paddingHorizontal: 13, paddingVertical: 8, borderRadius: android ? 20 : 19, borderCurve: "continuous", backgroundColor: m ? m.primaryContainer : c.tint }}>
                  <Text dynamicTypeRamp={ios ? "body" : undefined} style={{ fontSize: ios ? 17 : 16, lineHeight: 22, color: m ? m.onPrimaryContainer : c.onPrimary }}>
                    {item.text}
                  </Text>
                </View>
              )}
            </Pressable>
            {going ? (
              <View accessible accessibilityLabel={t`Sending`} style={{ paddingHorizontal: 6 }}>
                <Symbol name="clock" size={12} color={c.secondaryLabel} />
              </View>
            ) : (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Symbol name="exclamationmark.circle" size={13} color={c.destructive} />
                <Text onPress={() => retry(item)} style={{ fontSize: 13, color: c.destructive }}>
                  {t`Not sent. Tap to try again.`}
                </Text>
                <Pressable android_ripple={RIPPLE} hitSlop={2} accessibilityRole="button" accessibilityLabel={t`Delete`} onPress={() => discard(item)} style={{ minHeight: 44, minWidth: 44, alignItems: "center", justifyContent: "center" }}>
                  <Text style={{ fontSize: 13, fontWeight: "600", color: c.label }}>{t`Delete`}</Text>
                </Pressable>
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}
