import { router, Stack } from "expo-router";
import { View } from "react-native";
import { EmptyState } from "@/components/ui";
import { useColors } from "@/lib/colors";

/** A link the app does not know (an old or mistyped link): say so in Chinese and offer the way home. */
export default function NotFound() {
  const c = useColors();
  return (
    <View className="flex-1 justify-center bg-background" style={process.env.EXPO_OS === "ios" ? { backgroundColor: c.systemBackground } : undefined}>
      <Stack.Screen options={{ headerShown: true, title: "找不到页面" }} />
      <EmptyState
        icon="questionmark.circle"
        title="这个页面不存在"
        description="链接可能已失效，或内容已被删除。"
        action={{ label: "回到首页", onPress: () => router.dismissTo("/") }}
      />
    </View>
  );
}
