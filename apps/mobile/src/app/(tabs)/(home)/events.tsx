import { useLingui } from "@lingui/react/macro";
import { router } from "expo-router";
import { useState } from "react";
import { Pressable, ScrollView, View, type ScrollViewInstance } from "react-native";
import { MIN_TARGET, useScrollBottomInset } from "@/components/community-hub";
import { Fab } from "@/components/fab";
import { useHubScroll, useNameRowHidden } from "@/components/hub";
import { useCanCreateEvent } from "@/components/hub-header";
import { Symbol } from "@/components/symbol";
import { EventMonthCalendar } from "@/components/event-calendar";
import { EventsList, type EventTab } from "@/components/events";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { PRESSED_OPACITY, RIPPLE } from "@/lib/style";

type EventsView = "list" | "calendar";

/** Events in the Home hub: the list, or the month calendar; the button beside the list's filter swaps them. */
export default function Events() {
  const { t } = useLingui();
  const c = useColors();
  const bottomInset = useScrollBottomInset({ tabBar: true, fab: true });
  const { ref, scroll } = useHubScroll<ScrollViewInstance>();
  const scrolled = useNameRowHidden("events");
  const [tab, setTab] = useState<EventTab>("upcoming");
  const [view, setView] = useState<EventsView>("list");
  const canCreate = useCanCreateEvent();
  const calendar = view === "calendar";
  const viewButton = (
    <Pressable android_ripple={RIPPLE}
      accessibilityRole="button"
      accessibilityLabel={calendar ? t`List view` : t`Calendar view`}
      onPress={() => {
        haptics.selection();
        setView(calendar ? "list" : "calendar");
      }}
      style={({ pressed }) => ({ width: MIN_TARGET, height: MIN_TARGET, alignItems: "center", justifyContent: "center", opacity: pressed ? PRESSED_OPACITY : 1 })}
    >
      <Symbol name={calendar ? "list.bullet" : "calendar"} size={22} color={c.label} />
    </Pressable>
  );

  return (
    <View style={{ flex: 1, backgroundColor: c.systemBackground }}>
      <ScrollView ref={ref} {...scroll} contentInsetAdjustmentBehavior="automatic" style={{ flex: 1 }} contentContainerStyle={{ paddingTop: 8, paddingBottom: bottomInset }}>
        {calendar ? (
          <>
            <View style={{ alignItems: "flex-end", paddingHorizontal: 20 }}>{viewButton}</View>
            <EventMonthCalendar />
          </>
        ) : (
          <EventsList tab={tab} onTab={setTab} trailing={viewButton} />
        )}
      </ScrollView>
      {canCreate && <Fab inTabs icon="calendar.badge.plus" label={scrolled ? undefined : t`New event`} accessibilityLabel={t`New event`} onPress={() => router.push("/events/new")} />}
    </View>
  );
}
