import { useLingui } from "@lingui/react/macro";
import { Stack, useLocalSearchParams } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useState } from "react";
import { FlatList, Pressable, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PicturePage } from "@/components/picture-page";
import { Symbol } from "@/components/symbol";
import { closeScreen as close } from "@/lib/close-screen";
import { parsePictures } from "@/lib/files";
import { useFileOpener } from "@/lib/open-file";
import { RIPPLE } from "@/lib/style";

const WHITE = "#FFFFFF";

/** A picture, full screen on black: swipe between the post's pictures, pinch to zoom, share or save it. */
export default function PictureScreen() {
  const { t } = useLingui();
  const params = useLocalSearchParams<{ pictures: string; index?: string }>();
  const pictures = parsePictures(params.pictures);
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [index, setIndex] = useState(() => Math.min(Number(params.index) || 0, Math.max(0, pictures.length - 1)));
  const [zoomed, setZoomed] = useState(false);
  // Android's button says Save, so it saves; iOS opens the share sheet either way.
  const file = useFileOpener({ save: true });
  const current = pictures[index];
  const position = `${index + 1} / ${pictures.length}`;

  const button = (label: string, icon: string, onPress: () => void, side: "left" | "right", busy = false) => (
    <Pressable android_ripple={RIPPLE} hitSlop={2}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy }}
      onPress={onPress}
      style={{ position: "absolute", top: insets.top + 8, [side]: 12, width: 44, height: 44, borderRadius: 22, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: "rgba(60,60,67,0.6)", opacity: busy ? 0.5 : 1 }}
    >
      <Symbol name={icon} size={20} color={WHITE} />
    </Pressable>
  );

  return (
    <View style={{ flex: 1, backgroundColor: "#000000" }} accessibilityViewIsModal onAccessibilityEscape={close}>
      <Stack.Screen options={{ headerShown: false }} />
      {/* Android; iOS takes it from the screen's options. */}
      <StatusBar style="light" />
      <FlatList
        data={pictures}
        horizontal
        pagingEnabled
        scrollEnabled={!zoomed}
        initialScrollIndex={index}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        keyExtractor={(p, i) => `${i}:${p.src}`}
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={(e) => setIndex(Math.round(e.nativeEvent.contentOffset.x / width))}
        renderItem={({ item, index: i }) => (
          <PicturePage picture={item} width={width} height={height} label={item.alt ?? t`Picture ${i + 1} of ${pictures.length}`} onZoom={setZoomed} />
        )}
      />
      {button(t`Close`, "xmark", close, "left")}
      {current ? button(process.env.EXPO_OS === "ios" ? t`Share` : t`Save`, process.env.EXPO_OS === "ios" ? "square.and.arrow.up" : "square.and.arrow.down", () => void file.open(current.src, current.alt), "right", file.progress !== null) : null}
      {pictures.length > 1 ? (
        <Text accessibilityElementsHidden importantForAccessibility="no" style={{ position: "absolute", bottom: insets.bottom + 16, alignSelf: "center", color: WHITE, fontSize: 13, fontVariant: ["tabular-nums"] }}>
          {position}
        </Text>
      ) : null}
    </View>
  );
}
