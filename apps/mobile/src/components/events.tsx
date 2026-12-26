import { plural, t as tr } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { formatClock } from "@terminus/client";
import { Redirect, router } from "expo-router";
import { useState } from "react";
import { Image } from "expo-image";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import { Hairline, MIN_TARGET } from "@/components/community-hub";
import { MenuChip } from "@/components/menu-chip";
import { MoreMenu } from "@/components/more-menu";
import { useRsvp } from "@/components/rsvp-hooks";
import { Symbol } from "@/components/symbol";
import { ActionSheet, EmptyState, ListState } from "@/components/ui";
import { fileSource, orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { eventDateParts, eventMonthHeading, eventRowTime, eventTimeLines } from "@/lib/event-time";
import { PRESSED_OPACITY, RADIUS } from "@/lib/style";
import { useM3, useTokens } from "@/lib/theme";
import type { EventSummary, Post } from "@/lib/types";

const ios = process.env.EXPO_OS === "ios";
const android = process.env.EXPO_OS === "android";

/** The event list's views; labels are read at render time (getters) so they follow the active language. */
export const TABS = {
  get upcoming() {
    return tr`Upcoming`;
  },
  get going() {
    return tr`My events`;
  },
  get past() {
    return tr`Past`;
  },
};
export type EventTab = keyof typeof TABS;
export const pad = (n: number) => String(n).padStart(2, "0");
/** A clock time in the active language ("14:05" / "2:05 PM"). */
export const hm = (d: Date) => formatClock(d);
export const placeText = (l: EventSummary["location"]) => (l.type === "online" ? tr`Online` : l.type === "in_person" ? (l.address ?? tr`In person`) : tr`Location TBD`);

/**
 * The event of a post on its feed card: date tile, when, where and my place in it. It opens the event, which is where
 * the answer is given. At large text the words go under the tile and take the whole width.
 */
export function CardEvent({ postId, event }: { postId: string; event: NonNullable<Post["event"]> }) {
  const c = useColors();
  const { t } = useLingui();
  const large = useWindowDimensions().fontScale >= 1.6;
  const me = useQuery(orpc.me.get.queryOptions());
  const times = eventTimeLines(event.startsAt, event.endsAt, me.data);
  const communityTime = times.community;
  const community = communityTime ? (ios ? t`${communityTime} community time` : t`Community time ${communityTime}`) : null;
  const place = placeText(event.location);
  const state = event.rsvp === "going" ? t({ message: "Going", context: "rsvp" }) : event.rsvp === "waitlist" ? t`Waitlisted` : null;
  const meta = { fontSize: ios ? 13 : 14, lineHeight: 18, color: c.secondaryLabel };
  const ramp = ios ? "footnote" : undefined;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={[times.mine, community, place, state].filter(Boolean).join(", ")}
      onPress={() => openEvent(postId)}
      android_ripple={android ? { color: `${c.label as string}1F`, foreground: true } : undefined}
      style={({ pressed }) => ({
        flexDirection: large ? "column" : "row",
        alignItems: large ? "flex-start" : "center",
        gap: large ? 8 : 12,
        padding: 12,
        borderRadius: RADIUS.container,
        borderCurve: "continuous",
        // iOS groups on a fill; Material outlines.
        ...(ios ? { backgroundColor: c.surfaceSecondary } : { borderWidth: 1, borderColor: c.separator }),
        opacity: pressed && ios ? PRESSED_OPACITY : 1,
      })}
    >
      <DateBlock date={event.startsAt} going={event.rsvp === "going"} />
      <View style={{ flex: large ? undefined : 1, minWidth: 0, gap: 2 }}>
        <Text allowFontScaling dynamicTypeRamp={ios ? "subheadline" : undefined} style={{ fontSize: ios ? 15 : 14, lineHeight: 20, fontWeight: "600", color: c.label }}>
          {times.mine}
        </Text>
        {community ? (
          <Text allowFontScaling dynamicTypeRamp={ramp} style={meta}>
            {community}
          </Text>
        ) : null}
        <Text numberOfLines={large ? undefined : 2} allowFontScaling dynamicTypeRamp={ramp} style={meta}>
          {place}
        </Text>
        {state ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Symbol name={event.rsvp === "going" ? "checkmark" : "clock"} size={13} weight="semibold" color={c.label} />
            <Text allowFontScaling dynamicTypeRamp={ramp} style={[meta, { flexShrink: 1, fontWeight: "600", color: c.label }]}>
              {state}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

/** An event's cover picture, 16:9 (used on event detail). */
export function EventCover({ url, radius = 12 }: { url: string; radius?: number }) {
  const c = useColors();
  return (
    <Image
      source={fileSource(url)}
      accessibilityIgnoresInvertColors
      contentFit="cover"
      transition={150}
      style={{ width: "100%", aspectRatio: 16 / 9, borderRadius: radius, borderCurve: "continuous", backgroundColor: c.surfaceSecondary }}
    />
  );
}

/**
 * Date tile:
 * - iOS: 40×40 pt, 8 pt radius, day 17 semibold above 12 pt month.
 * - Android: 44×48 dp, 10 dp radius, day 21 bold above 12 sp month.
 * It takes the accent only when the viewer is `going`.
 */
export function DateBlock({ date, going }: { date: Date; going?: boolean }) {
  const c = useColors();
  const tokens = useTokens();
  const ink = going ? tokens.accentForeground : c.label;
  const { fontScale } = useWindowDimensions();
  const { day, month } = eventDateParts(date);
  const minW = ios ? (fontScale > 1.35 ? 48 : 40) : fontScale > 1.35 ? 52 : 44;
  const minH = ios ? 40 : 48;
  return (
    <View
      style={{
        minWidth: minW,
        minHeight: minH,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: ios ? 3 : 4,
        paddingVertical: ios ? 2 : 5,
        borderRadius: ios ? RADIUS.control : RADIUS.field,
        borderCurve: "continuous",
        backgroundColor: going ? tokens.accent : c.dateTileBg,
      }}
    >
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        maxFontSizeMultiplier={1.4}
        style={{
          fontSize: ios ? 17 : android ? 21 : 20,
          lineHeight: ios ? 20 : android ? 24 : 23,
          fontWeight: ios ? "600" : "700",
          color: ink,
          fontVariant: ["tabular-nums"],
        }}
      >
        {day}
      </Text>
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        maxFontSizeMultiplier={1.4}
        style={{ fontSize: 12, lineHeight: ios ? 14 : 15, fontWeight: "500", color: going ? tokens.accentForeground : c.secondaryLabel }}
      >
        {month}
      </Text>
    </View>
  );
}

const openEvent = (id: string) => router.push({ pathname: "/events/[eventId]", params: { eventId: id } });

/**
 * Event RSVP control: neutral and outlined until the viewer answers. "Going" takes the accent fill and a check;
 * "Waitlisted" is not theirs yet, so it stays neutral, filled, with a clock. iOS 36 visible / 44 hit; Android 40 dp
 * visible / 48 dp target.
 */
function RsvpCapsule({ event: e }: { event: EventSummary }) {
  const c = useColors();
  const m = useM3();
  const tokens = useTokens();
  const { t } = useLingui();
  const [menu, setMenu] = useState(false);
  const { join, actions } = useRsvp(e, () => openEvent(e.id));
  const mine = e.viewer.rsvp;
  const isGoing = mine === "going";
  const isWaitlist = mine === "waitlist";
  // Why this member may not answer. A server that does not say leaves it to the answer itself.
  const gate = e.viewer.rsvpGate;
  // A closed event offers no way in, also in the moment after its place is given up.
  if ((e.ended && !isGoing) || (e.viewer.authorBlocked && !isGoing && !isWaitlist)) return null;
  if (gate && !isGoing && !isWaitlist) {
    // "Ended" and "not published" the row already shows.
    if (gate.code === "ended" || gate.code === "not_published") return null;
    return (
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, paddingTop: 4 }}>
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ paddingTop: 2 }}>
          <Symbol name="lock.fill" size={13} color={c.secondaryLabel} />
        </View>
        <Text allowFontScaling dynamicTypeRamp={ios ? "footnote" : undefined} style={{ flex: 1, fontSize: ios ? 13 : 14, lineHeight: 18, color: c.secondaryLabel }}>
          {gate.reason}
        </Text>
      </View>
    );
  }
  const label = isGoing ? t({ message: "Going", context: "rsvp" }) : isWaitlist ? t`Waitlisted` : e.full ? t`Join waitlist` : t`RSVP`;
  const signedUp = !e.ended && (isGoing || isWaitlist);
  const fg = isGoing ? tokens.accentForeground : c.label;
  const height = android ? 40 : 36;
  const target = android ? 48 : 44;
  const hit = (target - height) / 2;
  const capsule = (
    <View
      style={{
        minHeight: height,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        paddingHorizontal: android ? 16 : 14,
        paddingVertical: 6,
        borderRadius: RADIUS.full,
        borderWidth: 1,
        borderColor: isGoing ? tokens.accent : android && m ? m.outlineVariant : c.capsuleBorder,
        backgroundColor: isGoing ? tokens.accent : isWaitlist ? c.surfaceSecondary : "transparent",
      }}
    >
      {isGoing && <Symbol name="checkmark" size={15} weight="semibold" color={fg} />}
      {isWaitlist && <Symbol name="clock" size={15} color={fg} />}
      <Text numberOfLines={1} allowFontScaling dynamicTypeRamp={ios ? "subheadline" : undefined} style={{ fontSize: android ? 14 : 15, lineHeight: 20, fontWeight: "600", color: fg }}>
        {label}
      </Text>
    </View>
  );
  // Signed up with nothing left to do about it (the answer is closed, and there is no calendar entry to add).
  if (signedUp && actions.every((a) => a.hidden)) return <View style={{ minHeight: target, alignSelf: "flex-start", justifyContent: "center" }}>{capsule}</View>;
  // iOS: the capsule of someone signed up is a menu, so a tap meant to look can't lose the seat.
  if (signedUp && ios) return <MoreMenu fit label={label} actions={actions} trigger={<View style={{ minHeight: target, justifyContent: "center" }}>{capsule}</View>} />;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: isGoing, disabled: e.ended }}
        disabled={e.ended}
        onPress={() => (signedUp ? setMenu(true) : join())}
        hitSlop={{ top: hit, bottom: hit, left: 4, right: 4 }}
        android_ripple={android ? { color: `${fg as string}1F`, foreground: true } : undefined}
        style={({ pressed }) => ({ minHeight: target, minWidth: target, alignSelf: "flex-start", justifyContent: "center", borderRadius: RADIUS.full, overflow: "hidden", opacity: pressed && ios ? PRESSED_OPACITY : 1 })}
      >
        {capsule}
      </Pressable>
      {menu && <ActionSheet open title={e.title} actions={actions} onClose={() => setMenu(false)} />}
    </>
  );
}

/** Where my answer to one event stands: a place is mine (accent, check) or I am in line for one (neutral, clock). */
export function RsvpMark({ rsvp }: { rsvp: EventSummary["viewer"]["rsvp"] }) {
  const c = useColors();
  const tokens = useTokens();
  const going = rsvp === "going";
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: 28, height: 28, borderRadius: RADIUS.full, alignItems: "center", justifyContent: "center", backgroundColor: going ? tokens.accent : c.surfaceSecondary }}
    >
      <Symbol name={going ? "checkmark" : "clock"} size={16} weight="semibold" color={going ? tokens.accentForeground : c.secondaryLabel} />
    </View>
  );
}

/**
 * Flat event row (20 pt insets): date tile, title, "7:30–8:30 PM · Online", who hosts and how many go, "3 places left"
 * when it matters, and the RSVP under the text; the cover at the right when there is one. The row opens the event;
 * the RSVP is its own control on top.
 */
export function EventRow({ event: e }: { event: EventSummary; separator?: boolean }) {
  const c = useColors();
  const { t } = useLingui();
  // At large text the words get the whole width, without the cover, and as many lines as they need.
  const large = useWindowDimensions().fontScale >= 1.6;
  const me = useQuery(orpc.me.get.queryOptions());
  const when = eventRowTime(e.startsAt, me.data, e.endsAt);
  const communityTime = when.community;
  const where = `${when.time} · ${placeText(e.location)}`;
  const host = e.hosts[0]?.displayName;
  const others = e.hosts.length - 1;
  const hostedBy = !host ? null : others > 0 ? plural(others, { one: `Hosted by ${host} and # other`, other: `Hosted by ${host} and # others` }) : t`Hosted by ${host}`;
  const going = e.goingCount > 0 ? plural(e.goingCount, { one: "# going", other: "# going" }) : null;
  const blocked = e.viewer.authorBlocked ? t`From someone you blocked` : null;
  const about = [blocked, hostedBy, going, e.status !== "published" ? t({ message: "Draft", context: "event status" }) : null].filter(Boolean).join(" · ");
  const left = e.capacity === null || e.ended ? null : e.capacity - e.goingCount;
  const places = e.ended ? null : e.full ? t({ message: "Full", context: "event" }) : left !== null && left > 0 && left <= 3 ? plural(left, { one: "# place left", other: "# places left" }) : null;
  const meta = { fontSize: android ? 14 : 15, lineHeight: 20, color: c.secondaryLabel };
  return (
    <View>
      <Pressable
        accessibilityRole={blocked ? "text" : "link"}
        accessibilityLabel={[e.title, where, about, places].filter(Boolean).join(", ")}
        // Closed by a block: there is no page behind it, only the place to give up.
        onPress={blocked ? undefined : () => openEvent(e.id)}
        android_ripple={android && !blocked ? { color: `${c.label as string}12` } : undefined}
        style={({ pressed }) => ({ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, backgroundColor: pressed ? c.surfaceSecondary : c.systemBackground })}
      />
      {/* Taps fall through to the row behind, except on the RSVP. */}
      <View pointerEvents="box-none" style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 20, paddingVertical: 14 }}>
        <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <DateBlock date={e.startsAt} going={e.viewer.rsvp === "going"} />
        </View>
        <View pointerEvents="box-none" style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ gap: ios ? 2 : 4 }}>
            <Text numberOfLines={large ? undefined : 2} allowFontScaling dynamicTypeRamp={ios ? "headline" : undefined} style={{ fontSize: android ? 18 : 17, lineHeight: android ? 24 : 22, fontWeight: "600", color: c.label }}>
              {e.title}
            </Text>
            <Text numberOfLines={large ? undefined : 2} allowFontScaling dynamicTypeRamp={ios ? "subheadline" : undefined} style={meta}>
              {where}
            </Text>
            {communityTime ? (
              <Text numberOfLines={large ? undefined : 1} allowFontScaling dynamicTypeRamp={ios ? "footnote" : undefined} style={{ fontSize: ios ? 13 : 14, lineHeight: 18, color: c.secondaryLabel }}>
                {ios ? t`${communityTime} community time` : t`Community time ${communityTime}`}
              </Text>
            ) : null}
            {about ? (
              <Text numberOfLines={large ? undefined : 2} allowFontScaling dynamicTypeRamp={ios ? "footnote" : undefined} style={{ fontSize: ios ? 13 : 14, lineHeight: 18, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
                {about}
              </Text>
            ) : null}
            {places ? (
              <Text allowFontScaling dynamicTypeRamp={ios ? "footnote" : undefined} style={{ fontSize: ios ? 13 : 14, lineHeight: 18, fontWeight: "600", color: c.label, fontVariant: ["tabular-nums"] }}>
                {places}
              </Text>
            ) : null}
          </View>
          <RsvpCapsule event={e} />
        </View>
        {e.coverUrl && !large ? (
          <View pointerEvents="none">
            <Image source={fileSource(e.coverUrl)} accessibilityIgnoresInvertColors contentFit="cover" style={{ width: 72, height: 72, borderRadius: RADIUS.container, borderCurve: "continuous", backgroundColor: c.surfaceSecondary }} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

/**
 * The page of an event closed by a block, reached from a notice or the home row: the place I hold in it, to give up.
 * Anything else that is not found says so (`children`).
 */
export function MissingEvent({ eventId, children }: { eventId: string; children: React.ReactNode }) {
  // Asked anew: a list kept from before may not have the place yet.
  const held = useQuery({ ...orpc.events.list.queryOptions({ input: { filter: "going", limit: 100 } }), refetchOnMount: "always" });
  const event = held.data?.items.find((e) => e.id === eventId && e.viewer.authorBlocked);
  const [shown, setShown] = useState(false);
  if (event && !shown) setShown(true);
  if (held.isLoading || (!event && !shown && held.isFetching)) return null;
  if (event) return <EventRow event={event} />;
  // Given up: there is nothing left here, and saying it does not exist would be about something else.
  return shown ? <Redirect href="/events" /> : children;
}

/** Flat events grouped by month with 13 pt secondary section headers, 20 pt side insets and hairlines. */
export function EventGroups({ items }: { items: EventSummary[] }) {
  const c = useColors();
  const months: { month: string; items: EventSummary[] }[] = [];
  for (const e of items) {
    const month = eventMonthHeading(e.startsAt);
    const last = months[months.length - 1];
    if (last?.month === month) last.items.push(e);
    else months.push({ month, items: [e] });
  }
  return (
    <View style={{ gap: 16 }}>
      {months.map((m) => (
        <View key={m.month}>
          <Text
            accessibilityRole="header"
            allowFontScaling
            dynamicTypeRamp={ios ? "footnote" : undefined}
            style={{ paddingHorizontal: 20, paddingTop: 4, paddingBottom: 6, fontSize: android ? 14 : 13, lineHeight: 18, fontWeight: "500", color: c.secondaryLabel }}
          >
            {m.month}
          </Text>
          {m.items.map((e, i) => (
            <View key={e.id}>
              {i > 0 && <Hairline />}
              <EventRow event={e} />
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

/** "My events": the places I have, then the lines I am in. Both come from one list, so it is split here. */
function MyEventGroups({ items }: { items: EventSummary[] }) {
  const c = useColors();
  const { t } = useLingui();
  const sections = [
    { rsvp: "going", title: t({ message: "Going", context: "rsvp" }) },
    { rsvp: "waitlist", title: t({ message: "Waitlist", context: "my events" }) },
  ] as const;
  return (
    <View style={{ gap: 24 }}>
      {sections.map((s) => {
        const mine = items.filter((e) => e.viewer.rsvp === s.rsvp);
        if (!mine.length) return null;
        return (
          <View key={s.rsvp} style={{ gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: android ? 16 : 20 }}>
              <RsvpMark rsvp={s.rsvp} />
              <Text accessibilityRole="header" allowFontScaling dynamicTypeRamp={ios ? "headline" : undefined} style={{ flex: 1, fontSize: android ? 16 : 17, lineHeight: 22, fontWeight: "600", color: c.label }}>
                {s.title}
              </Text>
            </View>
            <EventGroups items={mine} />
          </View>
        );
      })}
    </View>
  );
}

/**
 * Upcoming, my and past events of one space or of every space I can read.
 * Uses one outlined capsule menu chip ("Upcoming ⌄") with 16 pt before the list and flat rows with hairlines.
 */
export function EventsList({ spaceId, tab, onTab, header, trailing }: { spaceId?: string; tab: EventTab; onTab: (t: EventTab) => void; header?: React.ReactNode; trailing?: React.ReactNode }) {
  const { t } = useLingui();
  const list = useQuery(orpc.events.list.queryOptions({ input: { spaceId, filter: tab, limit: 100 } }));
  const all = list.data?.items ?? [];
  // An answer just taken back is still in the list until it reloads.
  const items = tab === "going" ? all.filter((e) => e.viewer.rsvp === "going" || e.viewer.rsvp === "waitlist") : all;
  const empty =
    items.length === 0 ? (
      <EmptyState
        icon="calendar"
        title={tab === "going" ? t`You haven't signed up for any upcoming events` : tab === "past" ? t`No past events yet` : t`No upcoming events right now`}
        description={t`We'll let you know when there's a new event.`}
      />
    ) : undefined;
  const padBottom = Math.max(0, 16 - Math.floor((MIN_TARGET - 34) / 2));
  return (
    <View>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: android ? 16 : 20, paddingBottom: padBottom }}>
        <MenuChip title={t`Events`} options={Object.entries(TABS) as [EventTab, string][]} value={tab} onChange={onTab} />
        {trailing}
      </View>
      {header}
      <ListState query={list} empty={empty}>
        {tab === "going" ? <MyEventGroups items={items} /> : <EventGroups items={items} />}
      </ListState>
    </View>
  );
}
