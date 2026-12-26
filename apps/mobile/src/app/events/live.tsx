import { useLingui } from "@lingui/react/macro";
import { Stack } from "expo-router";
import { ScrollView, View } from "react-native";
import { useColors, useGroupedHeader } from "@/lib/colors";
import { useHostableEvents } from "@/lib/live-hosting";
import { LiveEntry } from "@/components/live-entry";
import { EmptyState, ListState } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";

/** Go live: the events I host that are not over; each one starts (or joins) its small live video room. */
export default function StartLive() {
  const { t } = useLingui();
  const c = useColors();
  const groupedHeader = useGroupedHeader();
  const { items, query } = useHostableEvents();
  const empty = (
    <EmptyState
      icon={ios ? "dot.radiowaves.left.and.right" : undefined}
      title={t`No events to go live from`}
      description={t`Live rooms start from events: create an event in an events space first, then its hosts can go live here.`}
    />
  );
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      className="flex-1 bg-background"
      style={ios ? { backgroundColor: c.systemGroupedBackground } : undefined}
      contentContainerStyle={{ gap: ios ? 24 : 12, padding: ios ? 0 : 16, paddingTop: ios ? 8 : 16, paddingBottom: 32 }}
    >
      <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: t`Go live` }} />
      <ListState query={query} empty={items.length ? undefined : empty}>
        <View style={{ gap: ios ? 24 : 12 }}>
          {items.map((e) => (
            <LiveEntry key={e.id} eventId={e.id} grouped={ios} title={e.title} startsAt={e.startsAt} endsAt={e.endsAt} />
          ))}
        </View>
      </ListState>
    </ScrollView>
  );
}
