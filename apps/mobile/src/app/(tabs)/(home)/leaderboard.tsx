import type { MessageDescriptor } from "@lingui/core";
import { useHubScroll } from "@/components/hub";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { useState } from "react";
import { Pressable, ScrollView, type ScrollViewInstance, Text, View } from "react-native";
import { formatNumber, levelTitle, type Client } from "@terminus/client";
import { ActorAvatar, MemberTags } from "@/components/actor";
import { FilterPills, Hairline, useScrollBottomInset } from "@/components/community-hub";
import { LevelProgress, useGamification } from "@/components/members";
import { Symbol } from "@/components/symbol";
import { ErrorState, SkeletonRows } from "@/components/ui";
import { orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { RADIUS, RIPPLE } from "@/lib/style";
import { pageError } from "@/lib/screen-state";

const ios = process.env.EXPO_OS === "ios";
const android = process.env.EXPO_OS === "android";

type Window = "7d" | "30d" | "all";
const WINDOWS: Record<Window, MessageDescriptor> = {
  "7d": msg`7 days`,
  "30d": msg`30 days`,
  all: msg({ message: "All time", comment: "Leaderboard period" }),
};
type Entry = Awaited<ReturnType<Client["gamification"]["leaderboard"]>>["items"][number];
type Level = Awaited<ReturnType<Client["gamification"]["get"]>>["levels"][number];
type Unlock = Level["unlocks"][number];

const EMPTY: Record<Window, MessageDescriptor> = {
  "7d": msg`No one has earned points in the last 7 days.`,
  "30d": msg`No one has earned points in the last 30 days.`,
  all: msg`No one has earned points yet.`,
};

function levelLine(l: Level, total: number) {
  const share = formatNumber(total ? l.memberCount / total : 0, { style: "percent", maximumFractionDigits: 0 });
  return plural(l.minPoints, { one: `# point · ${share} of members`, other: `# points · ${share} of members` });
}

function UnlockLine({ u }: { u: Unlock }) {
  const { t } = useLingui();
  const c = useColors();
  const name = u.kind === "course" ? u.course.name : u.kind === "space" ? u.space.name : "";
  const text = u.kind === "dms" ? t`Message other members` : u.kind === "course" ? t`Take the course "${name}"` : u.space.type === "chat" ? t`Chat in "${name}"` : t`Post in "${name}"`;
  const emoji = u.kind === "course" ? u.course.emoji : u.kind === "space" ? u.space.emoji : null;
  const icon = u.kind === "dms" ? "bubble.left" : u.kind === "course" ? "book" : "number";
  const onPress =
    u.kind === "course"
      ? () => router.push({ pathname: "/courses/[courseId]", params: { courseId: u.course.id } })
      : u.kind === "space"
        ? () => router.push({ pathname: "/spaces/[spaceId]", params: { spaceId: u.space.id } })
        : undefined;
  return (
    <Pressable android_ripple={RIPPLE} hitSlop={12} accessibilityRole={onPress ? "link" : undefined} disabled={!onPress} onPress={onPress} style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 28 }}>
      {emoji ? (
        <Text style={{ fontSize: 13 }}>{emoji}</Text>
      ) : (
        <Symbol name={icon} size={13} color={c.secondaryLabel} />
      )}
      <Text allowFontScaling dynamicTypeRamp={ios ? "footnote" : undefined} style={{ flex: 1, fontSize: 13, color: onPress ? c.tint : c.label }}>
        {text}
      </Text>
    </Pressable>
  );
}

function RankRow({ entry, highlight }: { entry: Entry; highlight?: boolean }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => router.push({ pathname: "/members/[actorId]", params: { actorId: entry.actor.id } })}
      android_ripple={android ? { color: `${c.label as string}12` } : undefined}
      style={({ pressed }) => ({
        minHeight: 64,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 20,
        paddingVertical: 12,
        backgroundColor: highlight ? c.hereBg : pressed ? c.surfaceSecondary : c.systemBackground,
      })}
    >
      <Text allowFontScaling style={{ width: 28, textAlign: "center", fontSize: 16, fontWeight: entry.rank <= 3 ? "700" : "500", color: entry.rank <= 3 ? c.label : c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
        {entry.rank}
      </Text>
      <ActorAvatar actor={entry.actor} size={40} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text allowFontScaling dynamicTypeRamp={ios ? "body" : undefined} style={{ fontSize: 17, fontWeight: "600", color: c.label }}>
          {entry.actor.displayName}
        </Text>
        <MemberTags tags={entry.actor.tags} />
      </View>
      <Text allowFontScaling style={{ fontSize: 15, fontWeight: "600", color: c.label, fontVariant: ["tabular-nums"] }}>
        +{entry.points}
      </Text>
    </Pressable>
  );
}

/** Leaderboard destination inside the Home hub: flat canvas, filter pills, 20 pt side insets and hairlines. */
export default function Leaderboard() {
  const { t } = useLingui();
  const c = useColors();
  const bottomInset = useScrollBottomInset({ tabBar: true });
  const { ref, scroll } = useHubScroll<ScrollViewInstance>();
  const g = useGamification();
  const [window, setWindow] = useState<Window>("30d");
  const board = useQuery(orpc.gamification.leaderboard.queryOptions({ input: { window, limit: 20 } }));
  const me = useQuery(orpc.me.get.queryOptions());
  const total = g.data?.levels.reduce((n, x) => n + x.memberCount, 0) ?? 0;
  const rows = board.data
    ? [...board.data.items, ...(board.data.me && !board.data.items.some((e) => e.actor.id === board.data!.me!.actor.id) ? [board.data.me] : [])]
    : [];

  return (
    <ScrollView
      ref={ref}
      {...scroll}
      contentInsetAdjustmentBehavior="automatic"
      style={{ flex: 1, backgroundColor: c.systemBackground }}
      contentContainerStyle={{ paddingBottom: bottomInset }}
    >
      <FilterPills
        options={(Object.keys(WINDOWS) as Window[]).map((w) => [w, t(WINDOWS[w])] as const)}
        value={window}
        onChange={setWindow}
        bottomSpacing={16}
      />

      {g.data?.me && me.data && (
        <View style={{ paddingHorizontal: 20, paddingBottom: 16 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 14, padding: 16, borderRadius: RADIUS.container, borderCurve: "continuous", backgroundColor: c.surfaceSecondary }}>
            <ActorAvatar actor={{ ...me.data, level: g.data.me.level }} size={56} showLevel />
            <View style={{ flex: 1 }}>
              <LevelProgress level={g.data.me.level} points={g.data.me.points} mine />
            </View>
          </View>
        </View>
      )}

      <Text accessibilityRole="header" allowFontScaling style={{ paddingHorizontal: 20, paddingBottom: 8, fontSize: 18, fontWeight: "600", color: c.label }}>
        {t`Ranking`}
      </Text>
      {pageError(board) && <ErrorState error={board.error} onRetry={() => board.refetch()} />}
      {!board.data && !board.error && (
        <View style={{ paddingHorizontal: 20 }}>
          <SkeletonRows of={board} />
        </View>
      )}
      {board.data?.items.length === 0 && (
        <Text allowFontScaling style={{ paddingHorizontal: 20, paddingVertical: 20, fontSize: 15, color: c.secondaryLabel }}>
          {window === "all" ? t`No one has earned points yet. Like the posts and comments you enjoy.` : t(EMPTY[window])}
        </Text>
      )}
      {rows.length > 0 && (
        <View style={{ paddingBottom: 20 }}>
          {rows.map((e, i) => (
            <View key={e.actor.id}>
              {i > 0 && <Hairline />}
              <RankRow entry={e} highlight={e.actor.id === me.data?.id} />
            </View>
          ))}
        </View>
      )}

      <Text accessibilityRole="header" allowFontScaling style={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 8, fontSize: 18, fontWeight: "600", color: c.label }}>
        {t`Levels`}
      </Text>
      {!g.data ? (
        <View style={{ paddingHorizontal: 20 }}>
          <SkeletonRows of={g} />
        </View>
      ) : (
        <View>
          {g.data.levels.map((l, i) => {
            const reached = (g.data.me?.level ?? 0) >= l.level;
            return (
              <View key={l.level}>
                {i > 0 && <Hairline />}
                <View style={{ paddingHorizontal: 20, paddingVertical: 14, gap: 6, opacity: reached ? 1 : 0.7 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <View style={{ width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center", backgroundColor: g.data?.me?.level === l.level ? c.hereBg : c.selectedBg }}>
                      <Text style={{ fontSize: 12, fontWeight: "600", color: g.data?.me?.level === l.level ? c.hereFg : c.selectedFg, fontVariant: ["tabular-nums"] }}>{l.level}</Text>
                    </View>
                    <Text allowFontScaling style={{ flex: 1, fontSize: 16, fontWeight: "600", color: c.label }}>
                      {levelTitle(l)}
                    </Text>
                    <Symbol name={reached ? "lock.open" : "lock.fill"} size={16} color={c.secondaryLabel} />
                  </View>
                  <Text allowFontScaling style={{ fontSize: 13, color: c.secondaryLabel }}>
                    {levelLine(l, total)}
                  </Text>
                  {l.unlocks.map((u) => (
                    <UnlockLine key={u.kind === "dms" ? "dms" : u.kind === "course" ? u.course.id : u.space.id} u={u} />
                  ))}
                </View>
              </View>
            );
          })}
        </View>
      )}

      <Text allowFontScaling style={{ paddingHorizontal: 20, paddingTop: 16, fontSize: 13, lineHeight: 18, color: c.secondaryLabel }}>
        {t`Each like on your posts and comments earns 1 point. Admins, Agents and members who chose not to appear in the member directory aren't ranked.`}
      </Text>
    </ScrollView>
  );
}
