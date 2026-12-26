import { useLingui } from "@lingui/react/macro";
import { router, Stack } from "expo-router";
import { View } from "react-native";
import { EmptyState } from "@/components/ui";
import { useColors } from "@/lib/colors";

/** A link the app does not know (an old or mistyped link): say so and offer the way home. */
export default function NotFound() {
  const { t } = useLingui();
  const c = useColors();
  return (
    <View className="flex-1 justify-center bg-background" style={process.env.EXPO_OS === "ios" ? { backgroundColor: c.systemBackground } : undefined}>
      <Stack.Screen options={{ headerShown: true, title: t`Page not found` }} />
      <EmptyState
        icon="questionmark.circle"
        title={t`This page doesn't exist`}
        description={t`The link may have expired, or the content was deleted.`}
        action={{ label: t`Back to home`, onPress: () => router.dismissTo("/") }}
      />
    </View>
  );
}
