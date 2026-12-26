import { Tabs } from "expo-router/js-tabs";
import { View } from "react-native";
import { BottomEdgeScrim } from "@/components/bottom-fade";
import { HubHeader } from "@/components/hub-header";
import { useNavColors } from "@/lib/colors";

/**
 * Community hub tab: Feed, Spaces, Courses, Events, Members and Leaderboard under one header. They are tabs whose bar
 * is that header, so each page stays mounted and keeps its place and its filter when you come back to it.
 */
export default function HomeHubLayout() {
  const nav = useNavColors();
  return (
    <View style={{ flex: 1, backgroundColor: nav.background }}>
      <Tabs tabBar={(props) => <HubHeader {...props} />} backBehavior="firstRoute" screenOptions={{ headerShown: false, tabBarPosition: "top", sceneStyle: { backgroundColor: nav.background } }}>
        <Tabs.Screen name="index" />
        <Tabs.Screen name="spaces" />
        <Tabs.Screen name="courses" />
        <Tabs.Screen name="events" />
        <Tabs.Screen name="members" />
        <Tabs.Screen name="leaderboard" />
      </Tabs>
      <BottomEdgeScrim mode="tab" />
    </View>
  );
}
