import { useLingui } from "@lingui/react/macro";
import { Stack, useLocalSearchParams } from "expo-router";
import { ScrollView } from "react-native";
import { HostedLessonVideo } from "@/components/lesson-video";
import { useColors } from "@/lib/colors";

const ios = process.env.EXPO_OS === "ios";

/**
 * A hosted video on its own screen: where links in posts and lessons point (`/videos/<id>`, `?lesson=` when a lesson
 * shows it; videos imported from another platform). The API checks access before it hands out the address to play.
 */
export default function VideoScreen() {
  const { t } = useLingui();
  const c = useColors();
  const { videoId, lesson } = useLocalSearchParams<{ videoId: string; lesson?: string }>();
  return (
    <ScrollView className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemBackground } : undefined} contentContainerStyle={{ padding: 16 }} contentInsetAdjustmentBehavior="automatic">
      <Stack.Screen options={{ headerShown: true, title: t`Video` }} />
      <HostedLessonVideo videoId={videoId} lessonId={lesson} blockId={videoId} watchedPercent={0} />
    </ScrollView>
  );
}
