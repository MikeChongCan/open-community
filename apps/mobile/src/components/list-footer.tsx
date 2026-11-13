import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useColors } from "@/lib/colors";

/** The foot of a paged list: a spinner while the next page loads, a tap-to-retry line when it failed. */
export function ListFooter({ loading, failed, onRetry }: { loading: boolean; failed: boolean; onRetry: () => void }) {
  const colors = useColors();
  if (failed) {
    return (
      <Pressable accessibilityRole="button" onPress={onRetry} style={{ alignItems: "center", paddingVertical: 16 }}>
        <Text style={{ fontSize: 14, color: colors.secondaryLabel }}>加载失败，点按重试</Text>
      </Pressable>
    );
  }
  return loading ? (
    <View style={{ alignItems: "center", paddingVertical: 16 }}>
      <ActivityIndicator />
    </View>
  ) : null;
}

/** For a paged list inside a screen that scrolls as a whole (so it has no end-reached event): a "加载更多" row. */
export function LoadMoreRow({ query, label }: { query: { hasNextPage: boolean; isFetchingNextPage: boolean; isFetchNextPageError: boolean; fetchNextPage: () => unknown }; label: string }) {
  const colors = useColors();
  if (!query.hasNextPage) return null;
  if (query.isFetchingNextPage) return <ListFooter loading failed={false} onRetry={() => {}} />;
  return (
    <Pressable accessibilityRole="button" onPress={() => void query.fetchNextPage()} style={{ alignItems: "center", paddingVertical: 12, minHeight: 44, justifyContent: "center" }}>
      <Text style={{ fontSize: 15, color: colors.tint }}>{query.isFetchNextPageError ? "加载失败，点按重试" : label}</Text>
    </Pressable>
  );
}
