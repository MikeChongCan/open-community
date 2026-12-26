import { useLingui } from "@lingui/react/macro";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useColors } from "@/lib/colors";

/** The foot of a paged list: a spinner while the next page loads, a tap-to-retry line when it failed. */
export function ListFooter({ loading, failed, onRetry }: { loading: boolean; failed: boolean; onRetry: () => void }) {
  const colors = useColors();
  const { t } = useLingui();
  if (failed) {
    return (
      <Pressable accessibilityRole="button" onPress={onRetry} style={{ alignItems: "center", justifyContent: "center", minHeight: process.env.EXPO_OS === "android" ? 48 : 44, paddingVertical: 16 }}>
        <Text style={{ fontSize: process.env.EXPO_OS === "ios" ? 15 : 14, color: colors.secondaryLabel, textAlign: "center", paddingHorizontal: 16 }}>{t`Couldn't load. Tap to try again.`}</Text>
      </Pressable>
    );
  }
  return loading ? (
    <View style={{ alignItems: "center", paddingVertical: 16 }}>
      <ActivityIndicator />
    </View>
  ) : null;
}

/** For a paged list inside a screen that scrolls as a whole (so it has no end-reached event): a "Load more" row. */
export function LoadMoreRow({ query, label }: { query: { hasNextPage: boolean; isFetchingNextPage: boolean; isFetchNextPageError: boolean; fetchNextPage: () => unknown }; label: string }) {
  const colors = useColors();
  const { t } = useLingui();
  if (!query.hasNextPage) return null;
  if (query.isFetchingNextPage) return <ListFooter loading failed={false} onRetry={() => {}} />;
  return (
    <Pressable accessibilityRole="button" onPress={() => void query.fetchNextPage()} android_ripple={{ color: `${colors.label as string}1F` }} style={{ alignItems: "center", paddingVertical: 12, minHeight: process.env.EXPO_OS === "android" ? 48 : 44, justifyContent: "center" }}>
      <Text style={{ fontSize: 15, fontWeight: "600", color: colors.label }}>{query.isFetchNextPageError ? t`Couldn't load. Tap to try again.` : label}</Text>
    </Pressable>
  );
}
