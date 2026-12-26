import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { addMonths, calendarDays, calendarRange, dayNumber, dayStart, eventsByDay, formatDay, monthTitle, sameMonth, today, viewerTimeZone, type CalendarDay } from "@terminus/client";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { RADIUS, RIPPLE } from "@/lib/style";
import type { EventSummary } from "@/lib/types";
import { Hairline, MIN_TARGET } from "@/components/community-hub";
import { EventRow } from "@/components/events";
import { Symbol } from "@/components/symbol";
import { ListState } from "@/components/ui";

/** Dots under a day: one per event, at most this many. */
const MAX_DOTS = 3;

/**
 * Calendar: the month as a grid (Monday first, six weeks, as on the web), in my time zone. A day shows a dot per event
 * on it (multi-day events on each of their days, blue if I am going); tapping a day lists its events below. ‹ › page
 * months, Today comes back; tapping a day of the month before or after moves there.
 */
export function EventMonthCalendar({ spaceId }: { spaceId?: string }) {
  const c = useColors();
  const { t } = useLingui();
  const [month, setMonth] = useState<CalendarDay>(() => today());
  const [selected, setSelected] = useState<CalendarDay>(() => today());
  const { start, end, days } = calendarRange(month, "month");
  const list = useQuery(orpc.events.list.queryOptions({ input: { spaceId, from: dayStart(start).toISOString(), to: dayStart(end).toISOString(), filter: "all", limit: 500 } }));
  const items = list.data?.items ?? [];
  const byDay = eventsByDay(items, start, end);
  // The events I am going to are in the brand; the rest are grey.
  const colorOf = (e: EventSummary) => (e.viewer.rsvp === "going" ? c.tint : c.secondaryLabel);
  const todayDay = today();
  const cells = calendarDays(start, days);
  const dayEvents = byDay.get(selected) ?? [];
  const tz = viewerTimeZone();
  // Weekday names from Intl, in the grid's order (it starts on a Monday).
  const weekdays = cells.slice(0, 7).map((d) => formatDay(d, { weekday: "short" }));

  const go = (next: CalendarDay) => {
    haptics.selection();
    setMonth(next);
    // Keep the selection in the month shown: today in this month, else the same day number.
    setSelected(sameMonth(next, today()) ? today() : next);
  };
  const pick = (d: CalendarDay) => {
    haptics.selection();
    setSelected(d);
    if (!sameMonth(d, month)) setMonth(d);
  };
  const isThisMonth = sameMonth(month, todayDay);

  return (
    <View style={{ gap: 16 }}>
      <View style={{ marginHorizontal: 20, padding: 14, gap: 8, borderRadius: RADIUS.container, borderCurve: "continuous", backgroundColor: c.surfaceSecondary }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Text accessibilityRole="header" allowFontScaling dynamicTypeRamp="title3" style={{ flex: 1, fontSize: 20, fontWeight: "700", color: c.label, fontVariant: ["tabular-nums"] }}>
            {monthTitle(month)}
          </Text>
          {!isThisMonth && (
            <Pressable android_ripple={RIPPLE} accessibilityRole="button" accessibilityLabel={t`Back to today`} onPress={() => go(today())} hitSlop={8} style={{ minHeight: MIN_TARGET, justifyContent: "center" }}>
              <View style={{ paddingHorizontal: 12, minHeight: 32, justifyContent: "center", borderRadius: RADIUS.full, backgroundColor: c.systemBackground }}>
                <Text allowFontScaling style={{ fontSize: 15, fontWeight: "600", color: c.label }}><Trans>Today</Trans></Text>
              </View>
            </Pressable>
          )}
          <Pressable android_ripple={RIPPLE} accessibilityRole="button" accessibilityLabel={t`Previous month`} onPress={() => go(addMonths(month, -1))} style={{ width: MIN_TARGET, height: MIN_TARGET, alignItems: "center", justifyContent: "center" }}>
            <Symbol name="chevron.left" size={18} color={c.label} />
          </Pressable>
          <Pressable android_ripple={RIPPLE} accessibilityRole="button" accessibilityLabel={t`Next month`} onPress={() => go(addMonths(month, 1))} style={{ width: MIN_TARGET, height: MIN_TARGET, alignItems: "center", justifyContent: "center" }}>
            <Symbol name="chevron.right" size={18} color={c.label} />
          </Pressable>
        </View>
        <View style={{ flexDirection: "row" }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {weekdays.map((w, i) => (
            <Text key={i} numberOfLines={1} style={{ flex: 1, textAlign: "center", fontSize: 12, fontWeight: "600", color: i >= 5 ? c.secondaryLabel : c.secondaryLabel }}>
              {w}
            </Text>
          ))}
        </View>
        {Array.from({ length: days / 7 }, (_, week) => (
          <View key={week} style={{ flexDirection: "row" }}>
            {cells.slice(week * 7, week * 7 + 7).map((d) => {
              const events = byDay.get(d) ?? [];
              const inMonth = sameMonth(d, month);
              const isToday = d === todayDay;
              const isSelected = d === selected;
              const dateLabel = formatDay(d, { month: "long", day: "numeric" });
              const eventsLabel = events.length ? plural(events.length, { one: "# event", other: "# events" }) : t`No events`;
              return (
                <Pressable android_ripple={RIPPLE}
                  key={d}
                  accessibilityRole="button"
                  accessibilityLabel={isToday ? t`${dateLabel}, today, ${eventsLabel}` : t`${dateLabel}, ${eventsLabel}`}
                  accessibilityState={{ selected: isSelected }}
                  onPress={() => pick(d)}
                  style={{ flex: 1, alignItems: "center", paddingVertical: 4, gap: 3 }}
                >
                  <View
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 17,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: isSelected ? c.label : isToday ? c.systemFill : "transparent",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 17,
                        fontWeight: isToday || isSelected ? "700" : "400",
                        fontVariant: ["tabular-nums"],
                        color: isSelected ? c.systemBackground : inMonth ? c.label : c.secondaryLabel,
                      }}
                    >
                      {dayNumber(d)}
                    </Text>
                  </View>
                  <View style={{ flexDirection: "row", gap: 3, height: 6 }}>
                    {events.slice(0, MAX_DOTS).map((e) => (
                      <View key={e.id} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colorOf(e), opacity: inMonth ? 1 : 0.4 }} />
                    ))}
                  </View>
                </Pressable>
              );
            })}
          </View>
        ))}
        <Text dynamicTypeRamp="caption1" style={{ fontSize: 12, color: c.secondaryLabel, textAlign: "center" }}>
          <Trans>Shown in your time zone ({tz})</Trans>
        </Text>
      </View>

      <ListState query={list}>
        <DayEvents date={selected} events={dayEvents} />
      </ListState>
    </View>
  );
}

const dayTitle = (d: CalendarDay) => formatDay(d, { weekday: "short", month: "long", day: "numeric" });

/** The selected day's events, in start order. */
function DayEvents({ date, events }: { date: CalendarDay; events: EventSummary[] }) {
  const c = useColors();
  const sorted = [...events].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const heading = `${dayTitle(date)} · ${plural(sorted.length, { one: "# event", other: "# events" })}`;
  if (sorted.length === 0) {
    return (
      <View style={{ paddingHorizontal: 20, gap: 4 }}>
        <Text accessibilityRole="header" dynamicTypeRamp="footnote" style={{ fontSize: 13, fontWeight: "600", color: c.secondaryLabel }}>{dayTitle(date)}</Text>
        <Text dynamicTypeRamp="body" style={{ fontSize: 15, color: c.secondaryLabel }}><Trans>No events on this day</Trans></Text>
      </View>
    );
  }
  return (
    <View>
      <Text accessibilityRole="header" style={{ fontSize: 13, fontWeight: "600", color: c.secondaryLabel, paddingHorizontal: 20, paddingBottom: 4 }}>
        {heading}
      </Text>
      {sorted.map((e, i) => (
        <View key={e.id}>
          {i > 0 && <Hairline />}
          <EventRow event={e} />
        </View>
      ))}
    </View>
  );
}
