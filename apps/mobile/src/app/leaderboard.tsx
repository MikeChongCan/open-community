import { useQuery } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { levelTitle, type Client } from "@terminus/client";
import { orpc } from "@/lib/api";
import { ActorAvatar, MemberTags } from "@/components/actor";
import { LevelProgress, useGamification } from "@/components/members";
import { InsetGroup, GroupFooter, GroupHeader, RowSeparator } from "@/components/inset-grouped";
import { Segmented } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { Chip, EmptyState, ErrorState, SkeletonRows } from "@/components/ui";
import { useColors } from "@/lib/colors";

const ios = process.env.EXPO_OS === "ios";

const WINDOWS = { "7d": "7 天", "30d": "30 天", all: "全部" } as const;
type Window = keyof typeof WINDOWS;
type Entry = Awaited<ReturnType<Client["gamification"]["leaderboard"]>>["items"][number];
type Level = Awaited<ReturnType<Client["gamification"]["get"]>>["levels"][number];
type Unlock = Level["unlocks"][number];

/** What a level unlocks: an icon (the course's or space's own emoji when it has one) and one line. */
function UnlockLine({ u }: { u: Unlock }) {
  const c = useColors();
  const text = u.kind === "dms" ? "给其他成员发私信" : u.kind === "course" ? `学习课程「${u.course.name}」` : `在「${u.space.name}」${u.space.type === "chat" ? "聊天" : "发帖"}`;
  const emoji = u.kind === "course" ? u.course.emoji : u.kind === "space" ? u.space.emoji : null;
  const icon = u.kind === "dms" ? "bubble.left" : u.kind === "course" ? "book" : "number";
  const onPress =
    u.kind === "course"
      ? () => router.push({ pathname: "/courses/[courseId]", params: { courseId: u.course.id } })
      : u.kind === "space"
        ? () => router.push({ pathname: "/spaces/[spaceId]", params: { spaceId: u.space.id } })
        : undefined;
  return (
    <Pressable accessibilityRole={onPress ? "link" : undefined} disabled={!onPress} onPress={onPress} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      {emoji ? (
        <Text className="text-meta" style={ios ? { fontSize: 13 } : undefined}>
          {emoji}
        </Text>
      ) : (
        <Symbol name={icon} size={ios ? 13 : 14} color={ios ? c.secondaryLabel : c.label} />
      )}
      <Text className="flex-1 text-meta text-foreground" dynamicTypeRamp={ios ? "footnote" : undefined} style={ios ? { fontSize: 13, color: onPress ? c.tint : c.label } : undefined}>
        {text}
      </Text>
    </Pressable>
  );
}

function Row({ entry, highlight }: { entry: Entry; highlight?: boolean }) {
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => router.push({ pathname: "/members/[actorId]", params: { actorId: entry.actor.id } })}
      className={`flex-row items-center gap-3 border-b border-border px-4 py-3 ${highlight ? "bg-accent/60" : ""}`}
    >
      <Text className={`w-7 text-center text-body ${entry.rank > 3 ? "text-muted-foreground" : "font-semibold text-foreground"}`}>{entry.rank}</Text>
      <ActorAvatar actor={entry.actor} size={36} />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text numberOfLines={1} className="font-medium text-foreground">
          {entry.actor.displayName}
        </Text>
        <MemberTags tags={entry.actor.tags} />
      </View>
      <Text className="font-medium text-foreground">+{entry.points}</Text>
    </Pressable>
  );
}

/**
 * 排行榜 (after Skool): my level and the way to the next one, the nine levels with what each unlocks, and the ranking
 * for 7 days, 30 days or all time. Points come from likes received.
 */
export default function Leaderboard() {
  const g = useGamification();
  const [window, setWindow] = useState<Window>("30d");
  const board = useQuery(orpc.gamification.leaderboard.queryOptions({ input: { window, limit: 20 } }));
  const me = useQuery(orpc.me.get.queryOptions());
  const total = g.data?.levels.reduce((n, x) => n + x.memberCount, 0) ?? 0;
  const c = useColors();
  if (ios) return <IosLeaderboard window={window} setWindow={setWindow} total={total} g={g} board={board} meId={me.data?.id} me={me.data} />;
  return (
    <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-5 p-4 pb-12">
      <Stack.Screen options={{ headerShown: true, title: "排行榜" }} />
      <Text className="text-sm text-muted-foreground">帖子和评论每收到一个赞得 1 分。升级会解锁更多空间和功能。</Text>
      {g.data?.me && me.data && (
        <View className="flex-row items-center gap-4 rounded-2xl border border-border p-4">
          <ActorAvatar actor={{ ...me.data, level: g.data.me.level }} size={60} />
          <View className="flex-1">
            <LevelProgress level={g.data.me.level} points={g.data.me.points} />
          </View>
        </View>
      )}
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-h2 font-semibold text-foreground">排名</Text>
        <View className="flex-row gap-1.5">
          {(Object.keys(WINDOWS) as Window[]).map((w) => (
            <Chip key={w} label={WINDOWS[w]} selected={w === window} onPress={() => setWindow(w)} />
          ))}
        </View>
      </View>
      {board.error && <ErrorState error={board.error} onRetry={() => board.refetch()} />}
      {!board.data && !board.error && <SkeletonRows />}
      {board.data?.items.length === 0 && (
        <Text className="rounded-2xl border border-border p-6 text-center text-sm text-muted-foreground">
          {window === "all" ? "还没有人得分。给喜欢的帖子和评论点个赞吧。" : `最近 ${WINDOWS[window]}还没有人得分。`}
        </Text>
      )}
      {!!board.data?.items.length && (
        <View className="overflow-hidden rounded-2xl border border-border">
          {board.data.items.map((e) => (
            <Row key={e.actor.id} entry={e} highlight={e.actor.id === me.data?.id} />
          ))}
          {board.data.me && !board.data.items.some((e) => e.actor.id === board.data.me!.actor.id) && <Row entry={board.data.me} highlight />}
        </View>
      )}
      <Text className="text-h2 font-semibold text-foreground">等级</Text>
      {!g.data ? (
        <SkeletonRows />
      ) : (
        <View className="gap-2">
          {g.data.levels.map((l) => {
            const reached = (g.data.me?.level ?? 0) >= l.level;
            return (
              <View key={l.level} className={`gap-1.5 rounded-2xl border border-border p-3 ${reached ? "" : "bg-muted/40"}`}>
                <View className="flex-row items-center gap-2">
                  <View className="size-6 items-center justify-center rounded-full bg-foreground">
                    <Text className="text-xs font-medium text-background">{l.level}</Text>
                  </View>
                  <Text numberOfLines={1} className="flex-1 font-medium text-foreground">
                    {levelTitle(l)}
                  </Text>
                  <Symbol name={reached ? "lock.open" : "lock.fill"} size={16} color={c.secondaryLabel} />
                </View>
                <Text className="text-meta text-muted-foreground">
                  {l.minPoints} 分 · {total ? Math.round((l.memberCount / total) * 100) : 0}% 的成员
                </Text>
                {l.unlocks.map((u) => (
                  <UnlockLine key={u.kind === "dms" ? "dms" : u.kind === "course" ? u.course.id : u.space.id} u={u} />
                ))}
              </View>
            );
          })}
        </View>
      )}
      <Text className="text-xs text-muted-foreground">管理员、Agent 和选择不在成员目录中显示的成员不参与排名。</Text>
    </ScrollView>
  );
}

/** iOS: the same content as inset groups (my level, the nine levels, the ranking) on the grouped background. */
function IosLeaderboard({
  window,
  setWindow,
  total,
  g,
  board,
  meId,
  me,
}: {
  window: Window;
  setWindow: (w: Window) => void;
  total: number;
  g: ReturnType<typeof useGamification>;
  board: { data?: Awaited<ReturnType<Client["gamification"]["leaderboard"]>>; error: unknown; refetch: () => unknown };
  meId?: string;
  me?: { displayName: string; kind: "human" | "agent"; avatarUrl?: string | null } | null;
}) {
  const c = useColors();
  const rows = board.data ? [...board.data.items, ...(board.data.me && !board.data.items.some((e) => e.actor.id === board.data!.me!.actor.id) ? [board.data.me] : [])] : [];
  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.systemGroupedBackground }} contentContainerStyle={{ paddingTop: 8, paddingBottom: 40, gap: 24 }} contentInsetAdjustmentBehavior="automatic">
      <Stack.Screen options={{ headerShown: true, title: "排行榜", headerTransparent: true, headerStyle: { backgroundColor: "transparent" } }} />
      <InsetGroup footer="帖子和评论每收到一个赞得 1 分。升级会解锁更多空间和功能。">
        {g.data?.me && me ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 14, padding: 16 }}>
            <ActorAvatar actor={{ ...me, level: g.data.me.level }} size={56} />
            <View style={{ flex: 1 }}>
              <LevelProgress level={g.data.me.level} points={g.data.me.points} />
            </View>
          </View>
        ) : (
          <SkeletonRows count={1} />
        )}
      </InsetGroup>
      <View>
        <GroupHeader>排名</GroupHeader>
        <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
          <Segmented label="时间范围" options={Object.entries(WINDOWS) as [Window, string][]} value={window} onChange={setWindow} />
        </View>
        {board.error ? (
          <ErrorState error={board.error} onRetry={() => board.refetch()} />
        ) : !board.data ? (
          <SkeletonRows />
        ) : rows.length === 0 ? (
          <EmptyState icon="trophy" title={window === "all" ? "还没有人得分。" : `最近 ${WINDOWS[window]}还没有人得分。`} description={window === "all" ? "给喜欢的帖子和评论点个赞吧。" : undefined} />
        ) : (
          <InsetGroup>
            {rows.map((e, i) => (
              <IosRow key={e.actor.id} entry={e} highlight={e.actor.id === meId} separator={i < rows.length - 1} />
            ))}
          </InsetGroup>
        )}
        <GroupFooter>管理员、Agent 和选择不在成员目录中显示的成员不参与排名。</GroupFooter>
      </View>
      {!g.data ? (
        <SkeletonRows />
      ) : (
        <InsetGroup header="等级">
          {g.data.levels.map((l, i) => {
            const reached = (g.data.me?.level ?? 0) >= l.level;
            return (
              <View key={l.level} style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingLeft: 16, paddingRight: 16, paddingVertical: 11 }}>
                <View style={{ width: 29, height: 29, borderRadius: 14.5, alignItems: "center", justifyContent: "center", backgroundColor: reached ? c.tint : c.systemFill }}>
                  <Text style={{ fontSize: 14, fontWeight: "600", color: reached ? "#FFFFFF" : c.secondaryLabel, fontVariant: ["tabular-nums"] }}>{l.level}</Text>
                </View>
                <View style={{ flex: 1, gap: 3 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text numberOfLines={1} dynamicTypeRamp="body" style={{ flex: 1, fontSize: 17, color: reached ? c.label : c.secondaryLabel }}>
                      {levelTitle(l)}
                    </Text>
                    <Symbol name={reached ? "lock.open.fill" : "lock.fill"} size={14} color={reached ? c.tertiaryLabel : c.secondaryLabel} />
                  </View>
                  <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
                    {l.minPoints} 分 · {total ? Math.round((l.memberCount / total) * 100) : 0}% 的成员
                  </Text>
                  {l.unlocks.map((u) => (
                    <UnlockLine key={u.kind === "dms" ? "dms" : u.kind === "course" ? u.course.id : u.space.id} u={u} />
                  ))}
                </View>
                {i < g.data.levels.length - 1 && <RowSeparator inset={57} />}
              </View>
            );
          })}
        </InsetGroup>
      )}
    </ScrollView>
  );
}

const MEDAL = ["systemYellow", "systemGray", "systemOrange"] as const;

function IosRow({ entry, highlight, separator }: { entry: Entry; highlight?: boolean; separator: boolean }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => router.push({ pathname: "/members/[actorId]", params: { actorId: entry.actor.id } })}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 16, paddingRight: 16, paddingVertical: 10, backgroundColor: pressed ? c.systemFill : highlight ? c.tertiarySystemFill : undefined })}
    >
      <View style={{ width: 28, alignItems: "center" }}>
        {entry.rank <= 3 ? (
          <Symbol name="medal.fill" size={22} color={c[MEDAL[entry.rank - 1]]} />
        ) : (
          <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
            {entry.rank}
          </Text>
        )}
      </View>
      <ActorAvatar actor={entry.actor} size={36} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} dynamicTypeRamp="body" style={{ fontSize: 17, fontWeight: highlight ? "600" : "400", color: c.label }}>
          {entry.actor.displayName}
        </Text>
        <MemberTags tags={entry.actor.tags} />
      </View>
      <Text dynamicTypeRamp="body" style={{ fontSize: 17, fontWeight: "600", color: c.label, fontVariant: ["tabular-nums"] }}>
        +{entry.points}
      </Text>
      {separator && <RowSeparator inset={100} />}
    </Pressable>
  );
}
