import { useMutation, useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { DM_RESTRICTION_TEXT, levelTitle, onlineLabel } from "@terminus/client";
import { client, orpc } from "@/lib/api";
import { useColors, type SystemColors } from "@/lib/colors";
import { useOptimistic } from "@/lib/optimistic";
import { memberFollowPatch } from "@/lib/patches";
import { PRESSED_OPACITY } from "@/lib/style";
import { Symbol } from "@/components/symbol";
import type { MemberProfile } from "@/lib/types";
import { Button } from "@/components/ui";
import { plural } from "@lingui/core/macro";
import { Plural, useLingui } from "@lingui/react/macro";

const ios = process.env.EXPO_OS === "ios";
/** Levels, what they unlock and the viewer's points (cached; shared by the leaderboard, profiles and gates). */
export function useGamification() {
  return useQuery({ ...orpc.gamification.get.queryOptions(), staleTime: 60_000 });
}

/** Follow a member or stop, on screen at once. `following` is what the screen shows now. */
export function useFollowToggle() {
  const optimistic = useOptimistic();
  return (actorId: string, following: boolean) =>
    optimistic({
      key: `follow:${actorId}`,
      from: following,
      to: !following,
      roots: [orpc.directory.key(), orpc.members.key()],
      patch: (on) => memberFollowPatch(actorId, on),
      send: (on) => (on ? client.members.follow({ actorId }) : client.members.unfollow({ actorId })),
    });
}

/**
 * Follow (hear when they post) or stop following. Nobody follows themselves.
 * - List rows: an icon button, a person with a plus, a grey check mark once following (44 pt / 48 dp target).
 * - `prominent` (profile): a full-width outlined button beside Message, which is the next step there.
 */
export function FollowButton({ actorId, following, prominent }: { actorId: string; following: boolean; prominent?: boolean }) {
  const { t } = useLingui();
  const toggle = useFollowToggle();
  const me = useQuery(orpc.me.get.queryOptions());
  const c = useColors();
  const android = process.env.EXPO_OS === "android";
  const target = android ? 48 : 44;
  if (me.data?.id === actorId) return null;
  const label = following ? t`Following` : t`Follow`;
  const press = () => toggle(actorId, following);
  if (prominent)
    return (
      <View>
        <Button variant={following ? "mine" : "outline"} icon={following ? "checkmark" : "plus"} label={label} selected={following} onPress={press} />
      </View>
    );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: following }}
      onPress={press}
      android_ripple={android ? { color: `${c.label as string}1F`, borderless: true, radius: 22 } : undefined}
      style={({ pressed }) => ({ width: target, height: target, alignItems: "center", justifyContent: "center", opacity: pressed && ios ? PRESSED_OPACITY : 1 })}
    >
      <Symbol name={following ? "checkmark" : "person.badge.plus"} size={22} color={following ? c.secondaryLabel : c.label} />
    </Pressable>
  );
}

/** Opens (or starts) the DM; when they cannot be messaged the reason is written under the disabled button. */
export function MessageButton({ actorId, restriction }: { actorId: string; restriction: MemberProfile["messageRestriction"] }) {
  const { t } = useLingui();
  const g = useGamification();
  const open = useMutation(orpc.chat.openDm.mutationOptions({ onSuccess: (c) => router.push({ pathname: "/messages/[roomId]", params: { roomId: c.id } }) }));
  const minLevel = g.data?.dmMinLevel;
  const why = restriction === "level_too_low" && g.data ? t`Messaging unlocks at level ${minLevel}` : restriction ? DM_RESTRICTION_TEXT[restriction] : null;
  const c = useColors();
  if (restriction === "recipient_unclaimed") return null;
  const note = { marginTop: 4, fontSize: ios ? 13 : 12, textAlign: "center" as const };
  return (
    <View>
      <Button variant="primary" icon="bubble.left" label={t({ message: "Message", context: "verb" })} disabled={!!restriction || open.isPending} onPress={() => open.mutate({ actorId })} />
      {why && <Text style={[note, { color: c.secondaryLabel }]}>{why}</Text>}
      {open.error && <Text style={[note, { color: c.destructive }]}>{open.error.message}</Text>}
    </View>
  );
}

/** The presence colour, the same everywhere it is drawn (always beside its word). */
export function presenceColor(c: SystemColors, status: MemberProfile["online"]["status"]) {
  return status === "online" ? c.systemGreen : status === "idle" ? c.systemOrange : c.systemGray;
}

/** Online, idle or "Online 5 minutes ago". */
export function OnlineText({ online }: { online: MemberProfile["online"] }) {
  const c = useColors();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: presenceColor(c, online.status) }} />
      <Text dynamicTypeRamp={ios ? "footnote" : undefined} style={{ fontSize: ios ? 13 : 12, color: c.secondaryLabel }}>
        {onlineLabel(online)}
      </Text>
    </View>
  );
}

/** Level, points and the way to the next level (profile, leaderboard). The bar is in the brand only when it is `mine`. */
export function LevelProgress({ level, points, mine }: { level: number; points: number; mine?: boolean }) {
  const g = useGamification();
  const levels = g.data?.levels;
  const current = levels?.[level - 1];
  const next = levels?.[level];
  const pct = current && next ? Math.min(100, Math.round(((points - current.minPoints) / (next.minPoints - current.minPoints)) * 100)) : 100;
  const c = useColors();
  const { t } = useLingui();
  const title = current ? levelTitle(current) : t`Level ${level}`;
  const nextLevel = next?.level;
  const needed = next ? Math.max(0, next.minPoints - points) : 0;
  const progress = [
    plural(points, { one: "# point", other: "# points" }),
    next ? plural(needed, { one: `# more point to reach level ${nextLevel}`, other: `# more points to reach level ${nextLevel}` }) : t`Top level reached`,
  ].join(" · ");
  if (ios) {
    return (
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: 8 }}>
          <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontWeight: "600", color: c.label }}>
            {title}
          </Text>
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
            {progress}
          </Text>
        </View>
        <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: pct }} style={{ height: 4, borderRadius: 2, overflow: "hidden", backgroundColor: c.systemFill }}>
          <View style={{ height: 4, borderRadius: 2, width: `${Math.max(pct, 2)}%`, backgroundColor: mine ? c.tint : c.secondaryLabel }} />
        </View>
      </View>
    );
  }
  return (
    <View className="gap-1.5">
      <View className="flex-row flex-wrap items-baseline justify-between gap-2">
        <Text className="text-sm font-medium text-foreground">{title}</Text>
        <Text className="text-meta text-muted-foreground">{progress}</Text>
      </View>
      {/* Android: the Material 3 linear progress indicator (4dp, primary on a secondaryContainer track). */}
      <View accessibilityRole="progressbar" className={`overflow-hidden rounded-full ${process.env.EXPO_OS === "android" ? "h-1" : "h-1.5"} ${mine ? "bg-accent" : "bg-muted"}`}>
        <View className={`h-full rounded-full ${mine ? "bg-primary" : "bg-foreground"}`} style={{ width: `${Math.max(pct, 2)}%` }} />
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
  const total = data.total;
  const summary = <Plural value={total} one="# post or comment in the past 12 months" other="# posts and comments in the past 12 months" />;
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
          {summary}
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
      <Text className="text-meta text-muted-foreground">{summary}</Text>
    </View>
  );
}
