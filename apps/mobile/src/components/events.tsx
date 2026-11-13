import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { Image } from "expo-image";
import { Pressable, Text, View } from "react-native";
import { fileSource, orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { eventRowTime } from "@/lib/event-time";
import type { EventSummary, Me, SpaceSummary } from "@/lib/types";
import { Cell, InsetGroup } from "@/components/inset-grouped";
import { Segmented } from "@/components/screen-controls";
import { Chip, ChipRow, EmptyState, ListState } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";

export const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
export const TABS = { upcoming: "即将开始", going: "我报名的", past: "往期" } as const;
export type EventTab = keyof typeof TABS;
export const pad = (n: number) => String(n).padStart(2, "0");
export const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const placeText = (l: EventSummary["location"]) => (l.type === "online" ? "线上" : l.type === "in_person" ? (l.address ?? "线下") : "地点待定");

/** Event spaces I may create events in (the same rule as the web's 新建活动). */
export function eventSpaces(spaces: SpaceSummary[] | undefined, me: Me | undefined) {
  if (!spaces || !me) return [];
  return spaces.filter((s) => s.type === "events" && (s.isMember || me.role === "admin") && (s.postSettings.membersCanPost || me.role !== "member"));
}

/** An event's cover picture, 16:9 (the card's and the page's header). */
export function EventCover({ url, radius = 12 }: { url: string; radius?: number }) {
  const c = useColors();
  return (
    <Image
      source={fileSource(url)}
      accessibilityIgnoresInvertColors
      contentFit="cover"
      transition={150}
      style={{ width: "100%", aspectRatio: 16 / 9, borderRadius: radius, backgroundColor: c.tertiarySystemFill }}
    />
  );
}

/** The date block (month, day, weekday) of design v0.4's event rows. iOS: a filled tile, the month in red as in Calendar. */
export function DateBlock({ date, size = 56 }: { date: Date; size?: number }) {
  const c = useColors();
  if (ios) {
    return (
      <View style={{ width: size, alignItems: "center", paddingVertical: 6, borderRadius: 10, borderCurve: "continuous", backgroundColor: c.tertiarySystemFill }}>
        <Text dynamicTypeRamp="caption2" style={{ fontSize: 11, fontWeight: "600", color: c.systemRed }}>
          {date.getMonth() + 1}月
        </Text>
        <Text dynamicTypeRamp="title2" style={{ fontSize: 22, lineHeight: 26, fontWeight: "600", color: c.label, fontVariant: ["tabular-nums"] }}>
          {pad(date.getDate())}
        </Text>
        <Text dynamicTypeRamp="caption2" style={{ fontSize: 11, color: c.secondaryLabel }}>
          {WEEKDAYS[date.getDay()]}
        </Text>
      </View>
    );
  }
  return (
    <View className="items-center rounded-xl border border-border py-1.5" style={{ width: size }}>
      <Text className="text-xs font-semibold text-event">{date.getMonth() + 1}月</Text>
      <Text className="text-title-sm font-semibold text-foreground">{pad(date.getDate())}</Text>
      <Text className="text-xs text-muted-foreground">{WEEKDAYS[date.getDay()]}</Text>
    </View>
  );
}

const openEvent = (id: string) => router.push({ pathname: "/events/[eventId]", params: { eventId: id } });

/**
 * One event in a list: date, title, time and place, how many go, and my RSVP. iOS: a grouped cell (put it in an
 * InsetGroup; `separator={false}` on the last one).
 */
export function EventRow({ event: e, separator = true }: { event: EventSummary; separator?: boolean }) {
  const c = useColors();
  const me = useQuery(orpc.me.get.queryOptions());
  if (ios) {
    const when = eventRowTime(e.startsAt, me.data);
    return (
      <Cell
        leading={<DateBlock date={e.startsAt} size={48} />}
        inset={76}
        separator={separator}
        chevron
        trailing={e.coverUrl ? <Image source={fileSource(e.coverUrl)} accessibilityIgnoresInvertColors contentFit="cover" style={{ width: 56, height: 56, borderRadius: 8, backgroundColor: c.tertiarySystemFill }} /> : undefined}
        onPress={() => openEvent(e.id)}
        title={
          <Text numberOfLines={2} dynamicTypeRamp="headline" style={{ fontSize: 17, fontWeight: "600", color: c.label }}>
            {e.title}
          </Text>
        }
        subtitle={
          <Text numberOfLines={2} dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
            {when.time} · {placeText(e.location)}
            {when.community ? <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.tertiaryLabel }}>{`\n社区时间 ${when.community}`}</Text> : null}
          </Text>
        }
        detail={
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
            {e.goingCount} 人报名{e.full ? " · 已满" : ""}
            {e.status !== "published" ? " · 草稿" : ""}
            {e.viewer.rsvp === "going" ? <Text style={{ color: c.systemGreen, fontWeight: "600" }}> · 已报名</Text> : null}
            {e.viewer.rsvp === "waitlist" ? " · 候补中" : ""}
          </Text>
        }
      />
    );
  }
  return (
    <Pressable accessibilityRole="link" onPress={() => openEvent(e.id)} android_ripple={{ color: `${c.tint as string}22` }} className="overflow-hidden rounded-2xl border border-border bg-card">
     {e.coverUrl && <EventCover url={e.coverUrl} radius={0} />}
     <View className="flex-row items-center gap-3 p-4">
      <DateBlock date={e.startsAt} />
      <View className="flex-1 gap-0.5">
        <Text numberOfLines={1} className="text-body font-semibold text-foreground">
          {e.title}
        </Text>
        <Text numberOfLines={1} className="text-xs text-muted-foreground">
          {hm(e.startsAt)} · {placeText(e.location)}
        </Text>
        <Text className="text-xs text-muted-foreground">
          {e.goingCount} 人报名{e.full ? " · 已满" : ""}
          {e.status !== "published" ? " · 草稿" : ""}
        </Text>
      </View>
      {e.viewer.rsvp === "going" && <Text className="text-xs font-medium text-success">已报名</Text>}
      {e.viewer.rsvp === "waitlist" && <Text className="text-xs text-muted-foreground">候补中</Text>}
     </View>
    </Pressable>
  );
}

const monthOf = (d: Date) => `${d.getFullYear()}年${d.getMonth() + 1}月`;

/** Events in inset groups by month (iOS). */
export function EventGroups({ items }: { items: EventSummary[] }) {
  const months: { month: string; items: EventSummary[] }[] = [];
  for (const e of items) {
    const month = monthOf(e.startsAt);
    const last = months[months.length - 1];
    if (last?.month === month) last.items.push(e);
    else months.push({ month, items: [e] });
  }
  return (
    <View style={{ gap: 24 }}>
      {months.map((m) => (
        <InsetGroup key={m.month} title={m.month}>
          {m.items.map((e, i) => (
            <EventRow key={e.id} event={e} separator={i < m.items.length - 1} />
          ))}
        </InsetGroup>
      ))}
    </View>
  );
}

/**
 * Upcoming, mine and past events, of one space or of every space I can read. iOS: the tabs are a segmented control
 * and the events grouped cells (the screen gives no horizontal padding; the groups inset themselves).
 */
export function EventsList({ spaceId, tab, onTab, header }: { spaceId?: string; tab: EventTab; onTab: (t: EventTab) => void; header?: React.ReactNode }) {
  const list = useQuery(orpc.events.list.queryOptions({ input: { spaceId, filter: tab, limit: 100 } }));
  const items = list.data?.items ?? [];
  const empty =
    items.length === 0 ? (
      <EmptyState
        icon={ios ? "calendar" : undefined}
        title={tab === "going" ? "你还没有报名即将开始的活动" : tab === "past" ? "还没有往期活动" : "暂时没有即将开始的活动"}
        description="有新活动时会通知你。"
      />
    ) : undefined;
  if (ios) {
    return (
      <View style={{ gap: 20 }}>
        <View style={{ paddingHorizontal: 16 }}>
          <Segmented options={Object.entries(TABS) as [EventTab, string][]} value={tab} onChange={onTab} />
        </View>
        {header}
        <ListState query={list} empty={empty}>
          <EventGroups items={items} />
        </ListState>
      </View>
    );
  }
  return (
    <View className="gap-3">
      {process.env.EXPO_OS === "android" ? (
        // Material 3 segmented buttons (Jetpack Compose) for the three views.
        <Segmented options={Object.entries(TABS) as [EventTab, string][]} value={tab} onChange={onTab} />
      ) : (
        <ChipRow>
          {(Object.keys(TABS) as EventTab[]).map((t) => (
            <Chip key={t} label={TABS[t]} selected={tab === t} onPress={() => onTab(t)} />
          ))}
        </ChipRow>
      )}
      {header}
      <ListState query={list} empty={empty}>
        {items.map((e, i) => {
          const prev = items[i - 1];
          const newMonth = !prev || prev.startsAt.getMonth() !== e.startsAt.getMonth() || prev.startsAt.getFullYear() !== e.startsAt.getFullYear();
          return (
            <View key={e.id} className="gap-3">
              {newMonth && <Text className="px-1 pt-1 text-xs font-medium text-muted-foreground">{monthOf(e.startsAt)}</Text>}
              <EventRow event={e} />
            </View>
          );
        })}
      </ListState>
    </View>
  );
}
