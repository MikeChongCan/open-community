import { useQuery } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { useHostableEvents } from "@/lib/live-hosting";
import { orpc } from "@/lib/api";
import { useColors, useGroupedHeader } from "@/lib/colors";
import { EventsList, eventSpaces, type EventTab } from "@/components/events";
import { ScreenToolbar } from "@/components/screen-controls";
import { Button } from "@/components/ui";
import { Fab } from "@/components/fab";

const ios = process.env.EXPO_OS === "ios";

/** 活动: events in the spaces I can read, by month, in my time zone (upcoming, mine, past); hosts can create one. */
export default function Events() {
  const c = useColors();
  const groupedHeader = useGroupedHeader();
  const [tab, setTab] = useState<EventTab>("upcoming");
  const me = useQuery(orpc.me.get.queryOptions());
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  const canGoLive = useHostableEvents().items.length > 0;
  const canCreate = eventSpaces(spaces.data?.spaces, me.data).length > 0;
  if (ios) {
    return (
      <>
        <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ flex: 1, backgroundColor: c.systemGroupedBackground }} contentContainerStyle={{ paddingTop: 8, paddingBottom: 32 }}>
          <EventsList tab={tab} onTab={setTab} />
        </ScrollView>
        <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: "活动" }} />
        <ScreenToolbar items={[{ label: "开始直播", icon: "dot.radiowaves.left.and.right", hidden: !canGoLive, onPress: () => router.push("/events/live") }, { label: "新建活动", icon: "plus", hidden: !canCreate, onPress: () => router.push("/events/new") }]} />
      </>
    );
  }
  if (process.env.EXPO_OS === "android") {
    // Material 3: 新建活动 is the screen's floating action button; 开始直播 a filled button above the list.
    return (
      <View className="flex-1 bg-background">
        <Stack.Screen options={{ headerShown: true, title: "活动" }} />
        <ScrollView className="flex-1" contentContainerClassName="gap-3 p-4 pb-24">
          <EventsList tab={tab} onTab={setTab} header={canGoLive ? <Button icon="dot.radiowaves.left.and.right" label="开始直播" className="self-start" onPress={() => router.push("/events/live")} /> : undefined} />
        </ScrollView>
        {canCreate && <Fab icon="plus" label="新建活动" onPress={() => router.push("/events/new")} />}
      </View>
    );
  }
  return (
    <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-3 p-4 pb-12">
      <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: "活动" }} />
      <EventsList tab={tab} onTab={setTab} header={canCreate || canGoLive ? <View className="flex-row flex-wrap gap-2">{canCreate && <Button variant="outline" icon="plus" label="新建活动" onPress={() => router.push("/events/new")} />}{canGoLive && <Button icon="dot.radiowaves.left.and.right" label="开始直播" onPress={() => router.push("/events/live")} />}</View> : undefined} />
    </ScrollView>
  );
}
