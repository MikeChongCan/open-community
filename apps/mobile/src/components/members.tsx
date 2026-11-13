import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { Text, View } from "react-native";
import { DM_RESTRICTION_TEXT, levelTitle, levelUnlockText, onlineLabel } from "@terminus/client";
import { orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import type { MemberProfile } from "@/lib/types";
import { Capsule } from "@/components/screen-controls";
import { Button } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";

/** Levels, what they unlock and the viewer's points (cached; shared by the leaderboard, profiles and gates). */
export function useGamification() {
  return useQuery({ ...orpc.gamification.get.queryOptions(), staleTime: 60_000 });
}

/** Follow (hear when they post) or stop following. Nobody follows themselves. */
export function FollowButton({ actorId, following, quiet }: { actorId: string; following: boolean; /** iOS: the tinted capsule instead of the filled one (a button on every row of a list). */ quiet?: boolean }) {
  const queryClient = useQueryClient();
  const onSuccess = () => queryClient.invalidateQueries({ queryKey: orpc.members.key() }).then(() => queryClient.invalidateQueries({ queryKey: orpc.directory.key() }));
  const follow = useMutation(orpc.members.follow.mutationOptions({ onSuccess }));
  const unfollow = useMutation(orpc.members.unfollow.mutationOptions({ onSuccess }));
  const me = useQuery(orpc.me.get.queryOptions());
  const c = useColors();
  const error = follow.error ?? unfollow.error;
  if (me.data?.id === actorId) return null;
  if (ios) {
    // 关注 is the filled capsule; 已关注 the grey one, as in the system's follow buttons.
    return (
      <View style={{ alignItems: "flex-end" }}>
        <Capsule
          small
          prominent={!following && !quiet}
          label={following ? "已关注" : "关注"}
          disabled={follow.isPending || unfollow.isPending}
          onPress={() => (following ? unfollow : follow).mutate({ actorId })}
        />
        {error && <Text style={{ marginTop: 4, fontSize: 12, color: c.systemRed }}>{error.message}</Text>}
      </View>
    );
  }
  return (
    <View className="items-end">
      {/* Android: 关注 filled tonal, 已关注 outlined (Material's follow pattern in lists). */}
      <Button small variant={process.env.EXPO_OS === "android" ? (following ? "outline" : "secondary") : following ? "secondary" : "primary"} label={following ? "已关注" : "关注"} disabled={follow.isPending || unfollow.isPending} onPress={() => (following ? unfollow : follow).mutate({ actorId })} />
      {error && <Text className="mt-1 text-xs text-destructive">{error.message}</Text>}
    </View>
  );
}

/** Opens (or starts) the DM; when they cannot be messaged the reason is written next to the disabled button. */
export function MessageButton({ actorId, restriction }: { actorId: string; restriction: MemberProfile["messageRestriction"] }) {
  const g = useGamification();
  const open = useMutation(orpc.chat.openDm.mutationOptions({ onSuccess: (c) => router.push({ pathname: "/messages/[roomId]", params: { roomId: c.id } }) }));
  const why = restriction === "level_too_low" && g.data ? `${levelUnlockText(g.data.dmMinLevel)}私信` : restriction ? DM_RESTRICTION_TEXT[restriction] : null;
  const c = useColors();
  if (restriction === "recipient_unclaimed") return null;
  if (ios) {
    return (
      <View style={{ gap: 4 }}>
        <Capsule small icon="bubble.left" label="发消息" disabled={!!restriction || open.isPending} onPress={() => open.mutate({ actorId })} />
        {why && <Text style={{ fontSize: 12, color: c.secondaryLabel }}>{why}</Text>}
        {open.error && <Text style={{ fontSize: 12, color: c.systemRed }}>{open.error.message}</Text>}
      </View>
    );
  }
  return (
    <View className="gap-1">
      <Button small variant="outline" label="发消息" disabled={!!restriction || open.isPending} onPress={() => open.mutate({ actorId })} />
      {why && <Text className="text-xs text-muted-foreground">{why}</Text>}
      {open.error && <Text className="text-xs text-destructive">{open.error.message}</Text>}
    </View>
  );
}

const DOT = { online: "bg-success", idle: "bg-event", offline: "bg-input" } as const;

/** Online, idle or "x 分钟前在线". */
export function OnlineText({ online }: { online: MemberProfile["online"] }) {
  const c = useColors();
  if (ios) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: online.status === "online" ? c.systemGreen : online.status === "idle" ? c.systemOrange : c.systemGray }} />
        <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>
          {onlineLabel(online)}
        </Text>
      </View>
    );
  }
  return (
    <View className="flex-row items-center gap-1.5">
      <View className={`size-2 rounded-full ${DOT[online.status]}`} />
      <Text className="text-meta text-muted-foreground">{onlineLabel(online)}</Text>
    </View>
  );
}

/** Level, points and the way to the next level (profile, leaderboard). */
export function LevelProgress({ level, points }: { level: number; points: number }) {
  const g = useGamification();
  const levels = g.data?.levels;
  const current = levels?.[level - 1];
  const next = levels?.[level];
  const pct = current && next ? Math.min(100, Math.round(((points - current.minPoints) / (next.minPoints - current.minPoints)) * 100)) : 100;
  const c = useColors();
  if (ios) {
    return (
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: 8 }}>
          <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontWeight: "600", color: c.label }}>
            {current ? levelTitle(current) : `第 ${level} 级`}
          </Text>
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
            {points} 积分{next ? ` · 再得 ${Math.max(0, next.minPoints - points)} 分升到第 ${next.level} 级` : " · 已是最高级"}
          </Text>
        </View>
        <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: pct }} style={{ height: 4, borderRadius: 2, overflow: "hidden", backgroundColor: c.systemFill }}>
          <View style={{ height: 4, borderRadius: 2, width: `${Math.max(pct, 2)}%`, backgroundColor: c.tint }} />
        </View>
      </View>
    );
  }
  return (
    <View className="gap-1.5">
      <View className="flex-row flex-wrap items-baseline justify-between gap-2">
        <Text className="text-sm font-medium text-foreground">{current ? levelTitle(current) : `第 ${level} 级`}</Text>
        <Text className="text-meta text-muted-foreground">
          {points} 积分{next ? ` · 再得 ${Math.max(0, next.minPoints - points)} 分升到第 ${next.level} 级` : " · 已是最高级"}
        </Text>
      </View>
      {/* Android: the Material 3 linear progress indicator (4dp, primary on a secondaryContainer track). */}
      <View accessibilityRole="progressbar" className={`overflow-hidden rounded-full ${process.env.EXPO_OS === "android" ? "h-1 bg-accent" : "h-1.5 bg-muted"}`}>
        <View className={`h-full rounded-full ${process.env.EXPO_OS === "android" ? "bg-primary" : "bg-foreground"}`} style={{ width: `${Math.max(pct, 2)}%` }} />
      </View>
    </View>
  );
}

/**
 * Skool-style activity over the last 12 months: one square per day, weeks as columns, the latest weeks shown (the
 * phone is narrow).
 */
export function Heatmap({ data }: { data: { from: string; to: string; days: { date: string; count: number }[]; total: number } }) {
  const counts = new Map(data.days.map((d) => [d.date, d.count]));
  const end = new Date(`${data.to}T00:00:00Z`);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 7 * 22 - end.getUTCDay());
  const weeks: { date: string; count: number }[][] = [];
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    if (d.getUTCDay() === 0) weeks.push([]);
    const date = d.toISOString().slice(0, 10);
    weeks.at(-1)?.push({ date, count: date >= data.from ? (counts.get(date) ?? 0) : 0 });
  }
  const level = (n: number) => (n === 0 ? "bg-muted" : n === 1 ? "bg-success/50" : n <= 3 ? "bg-success/75" : "bg-success");
  const c = useColors();
  if (ios) {
    // System green at three strengths on the grey fill (the same in light and dark, as the system does).
    const fill = (n: number) => (n === 0 ? { backgroundColor: c.tertiarySystemFill } : { backgroundColor: c.systemGreen, opacity: n === 1 ? 0.45 : n <= 3 ? 0.7 : 1 });
    return (
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", gap: 3 }}>
          {weeks.map((week, i) => (
            <View key={i} style={{ gap: 3 }}>
              {week.map((day) => (
                <View key={day.date} style={[{ width: 10, height: 10, borderRadius: 2, borderCurve: "continuous" }, fill(day.count)]} />
              ))}
            </View>
          ))}
        </View>
        <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
          过去 12 个月发帖和评论 {data.total} 次
        </Text>
      </View>
    );
  }
  return (
    <View className="gap-2">
      <View className="flex-row gap-[3px]">
        {weeks.map((week, i) => (
          <View key={i} className="gap-[3px]">
            {week.map((day) => (
              <View key={day.date} className={`size-2.5 rounded-[2px] ${level(day.count)}`} />
            ))}
          </View>
        ))}
      </View>
      <Text className="text-meta text-muted-foreground">过去 12 个月发帖和评论 {data.total} 次</Text>
    </View>
  );
}
