import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { FlatList, Text, View } from "react-native";
import { formatRelative, REPORT_REASONS, REVIEW_REASONS } from "@terminus/client";
import { orpc } from "@/lib/api";
import { notice } from "@/lib/confirm";
import { Cell, InsetGroup } from "@/components/inset-grouped";
import { Symbol } from "@/components/symbol";
import { haptics } from "@/lib/haptics";
import { AuthorLine } from "@/components/actor";
import { Capsule, Segmented } from "@/components/screen-controls";
import { Button, Chip, ChipRow, EmptyState, ErrorState, Field, FormSheet, Notice, SkeletonRows } from "@/components/ui";
import { useColors } from "@/lib/colors";

const ios = process.env.EXPO_OS === "ios";

const TABS = { posts: "待审内容", join: "入群申请", spaces: "空间申请" } as const;
type Tab = keyof typeof TABS;
const REAPPLY = [
  { days: 30, label: "30 天后可再申请" },
  { days: 7, label: "7 天后" },
  { days: 0, label: "随时可以" },
  { days: null, label: "不允许再申请" },
] as const;

type Decision = { kind: "review" | "join" | "space"; id: string; name: string };

/**
 * 审核队列 on the phone (admins and moderators): approve or reject held posts and comments, community join
 * applications and private-space requests. Reports, the log, settings and everything else stay on the web.
 */
export default function ModerationQueue() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>(params.tab === "join" || params.tab === "spaces" ? params.tab : "posts");
  const [rejecting, setRejecting] = useState<Decision | null>(null);
  const [note, setNote] = useState("");
  const [reapply, setReapply] = useState<number | null>(30);
  const me = useQuery(orpc.me.get.queryOptions());
  const staff = me.data?.role === "admin" || me.data?.role === "moderator";
  const inbox = useQuery({ ...orpc.moderation.inbox.queryOptions({ input: { tab: "pending", limit: 50 } }), enabled: tab === "posts" && staff });
  const join = useQuery({ ...orpc.join.requests.queryOptions({ input: { status: "pending", limit: 50 } }), enabled: tab === "join" && staff, retry: false });
  const spaces = useQuery({ ...orpc.spaces.joinRequests.queryOptions({ input: { status: "pending", limit: 50 } }), enabled: tab === "spaces" });
  const done = (message: string) => {
    void queryClient.invalidateQueries();
    setRejecting(null);
    setNote("");
    notice(message);
  };
  const onError = (e: Error) => notice(e.message);
  const decide = useMutation(orpc.moderation.decide.mutationOptions({ onSuccess: (r) => done(r.status === "approved" ? "已通过，内容已发布" : "已拒绝，作者会看到你的说明"), onError }));
  const review = useMutation(orpc.join.review.mutationOptions({ onSuccess: (_, v) => done(v.decision === "approve" ? "已通过入群申请" : "已拒绝入群申请"), onError }));
  const spaceReview = useMutation(orpc.spaces.reviewJoinRequest.mutationOptions({ onSuccess: (_, v) => done(v.decision === "approve" ? "已通过，对方已加入空间" : "已拒绝"), onError }));
  const busy = decide.isPending || review.isPending || spaceReview.isPending;
  const c = useColors();
  // iOS: each item is its own rounded group on the grouped background (no outlines); text in system colors.
  const card = ios
    ? { style: { gap: 10, marginHorizontal: 16, padding: 16, borderRadius: 12, borderCurve: "continuous" as const, backgroundColor: c.secondarySystemGroupedBackground } }
    : { className: "gap-2 rounded-2xl border border-border p-4" };
  const t = ios
    ? {
        title: { style: { fontSize: 17, fontWeight: "600" as const, color: c.label }, dynamicTypeRamp: "headline" as const },
        body: { style: { fontSize: 15, lineHeight: 20, color: c.label }, dynamicTypeRamp: "subheadline" as const },
        label: { style: { fontSize: 13, color: c.secondaryLabel }, dynamicTypeRamp: "footnote" as const },
      }
    : { title: { className: "font-medium text-foreground" }, body: { className: "text-sm text-foreground" }, label: { className: "text-xs text-muted-foreground" } };
  const pill = (key: string, text: string, danger?: boolean) =>
    ios ? (
      <View key={key} style={{ borderRadius: 6, borderCurve: "continuous", backgroundColor: c.tertiarySystemFill, paddingHorizontal: 6, paddingVertical: 2 }}>
        <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: danger ? c.systemRed : c.secondaryLabel }}>
          {text}
        </Text>
      </View>
    ) : (
      <Text key={key} className={danger ? "rounded-full bg-destructive/10 px-2 py-0.5 text-xs text-destructive" : "rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"}>
        {text}
      </Text>
    );

  const confirmReject = () => {
    if (!rejecting || busy) return;
    const n = note.trim() || undefined;
    if (rejecting.kind === "review") decide.mutate({ reviewId: rejecting.id, decision: "reject", note: n ?? null });
    if (rejecting.kind === "join") review.mutate({ requestId: rejecting.id, decision: "reject", note: n, reapplyAfterDays: reapply });
    if (rejecting.kind === "space") spaceReview.mutate({ requestId: rejecting.id, decision: "reject", note: n, reapplyAfterDays: reapply });
  };
  const openReject = (decision: Decision) => {
    setNote("");
    setReapply(30);
    setRejecting(decision);
  };
  const actions = (approve: () => void, reject: Decision) =>
    ios ? (
      <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
        <Capsule size="regular"
          prominent
          icon="checkmark"
          label="通过"
          disabled={busy}
          onPress={approve}
        />
        <Capsule size="regular" destructive icon="xmark" label="拒绝…" disabled={busy} onPress={() => openReject(reject)} />
      </View>
    ) : (
    <View className="flex-row gap-2">
      <Button small label="通过" disabled={busy} onPress={approve} />
      <Button small variant="outline" label="拒绝…" disabled={busy} onPress={() => openReject(reject)} />
    </View>
  );

  const header = ios ? (
    <View style={{ gap: 10, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 }}>
      <Segmented label="审核队列" options={Object.entries(TABS) as [Tab, string][]} value={tab} onChange={setTab} />
      <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, paddingHorizontal: 16 }}>
        举报、审核日志和规则设置请在网页版的「审核」页处理。
      </Text>
    </View>
  ) : (
    <View className="gap-3 pb-2">
      <ChipRow>
        {(Object.keys(TABS) as Tab[]).map((t) => (
          <Chip key={t} label={TABS[t]} selected={tab === t} onPress={() => setTab(t)} />
        ))}
      </ChipRow>
      <Text className="text-meta text-muted-foreground">举报、审核日志和规则设置请在网页版的「审核」页处理。</Text>
    </View>
  );

  const reviews = (inbox.data?.items ?? []).flatMap((i) => (i.kind === "review" ? [i.review] : []));
  const reports = (inbox.data?.items ?? []).flatMap((i) => (i.kind === "report" ? [i.report] : []));
  type Row =
    | { kind: "review"; id: string; r: (typeof reviews)[number] }
    | { kind: "join"; id: string; j: NonNullable<typeof join.data>["items"][number] }
    | { kind: "space"; id: string; s: NonNullable<typeof spaces.data>["items"][number] };
  const rows: Row[] =
    tab === "posts"
      ? reviews.map((r) => ({ kind: "review" as const, id: r.id, r }))
      : tab === "join"
        ? (join.data?.items ?? []).map((j) => ({ kind: "join" as const, id: j.id, j }))
        : (spaces.data?.items ?? []).map((s) => ({ kind: "space" as const, id: s.id, s }));
  const query = tab === "posts" ? inbox : tab === "join" ? join : spaces;
  const empty = tab === "posts" ? "没有等待审核的内容" : tab === "join" ? "没有新的入群申请" : "没有新的空间申请";

  return (
    <View className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemGroupedBackground } : undefined}>
      <Stack.Screen options={{ headerShown: true, title: "审核队列", ...(ios ? { headerTransparent: true, headerStyle: { backgroundColor: "transparent" } } : {}) }} />
      {me.data && !staff && tab !== "spaces" ? (
        <EmptyState title="只有管理员和版主能使用审核队列" action={{ label: "回到首页", onPress: () => router.replace("/") }} />
      ) : (
        <FlatList
          contentContainerClassName={ios ? undefined : "gap-3 p-4 pb-12"}
          contentContainerStyle={ios ? { gap: 16, paddingBottom: 40 } : undefined}
          contentInsetAdjustmentBehavior="automatic"
          data={rows}
          keyExtractor={(x) => x.id}
          refreshing={query.isRefetching}
          onRefresh={() => query.refetch()}
          ListHeaderComponent={
            <>
              {header}
              {tab === "posts" && reports.length > 0 && (
                <View style={ios ? { marginHorizontal: 16 } : undefined}>
                  <Notice tone="accent">另有 {reports.length} 条举报待处理（{[...new Set(reports.map((r) => REPORT_REASONS[r.reason]))].join("、")}），请在网页版处理。</Notice>
                </View>
              )}
            </>
          }
          ListEmptyComponent={query.error ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : query.isPending ? <SkeletonRows /> : <EmptyState title={empty} description="新的申请会通知你。" />}
          renderItem={({ item }) => {
            if (item.kind === "review") {
              const r = item.r;
              return (
                <View {...card}>
                  <AuthorLine author={r.author} meta={`${r.subjectType === "post" ? "帖子" : "评论"} · ${formatRelative(r.createdAt)}`} />
                  <View className="flex-row flex-wrap gap-1">
                    {r.reasons.map((x) => pill(x, REVIEW_REASONS[x]))}
                    {r.matchedWords.length > 0 && pill("matched", `命中：${r.matchedWords.join("、")}`, true)}
                  </View>
                  {r.content?.title && <Text {...t.title}>{r.content.title}</Text>}
                  <Text numberOfLines={6} {...t.body} onPress={() => r.content && router.push({ pathname: "/posts/[postId]", params: { postId: r.content.postId } })}>
                    {r.content?.deleted ? "（作者已删除）" : (r.content?.excerpt ?? "")}
                  </Text>
                  {actions(() => decide.mutate({ reviewId: r.id, decision: "approve" }), { kind: "review", id: r.id, name: r.author.displayName })}
                </View>
              );
            }
            if (item.kind === "join") {
              const j = item.j;
              return (
                <View {...card}>
                  <AuthorLine author={j.applicant} meta={`申请加入社区 · ${formatRelative(j.createdAt)}`} />
                  {j.answers.map((a) => (
                    <View key={a.questionId} className="gap-0.5">
                      <Text {...t.label}>{a.prompt}</Text>
                      <Text {...t.body}>{a.answer || "（未填写）"}</Text>
                    </View>
                  ))}
                  {j.suggestion && (
                    <Text
                      className={ios ? undefined : "rounded-lg bg-muted px-3 py-2 text-meta text-muted-foreground"}
                      style={ios ? { overflow: "hidden", borderRadius: 8, backgroundColor: c.tertiarySystemFill, paddingHorizontal: 12, paddingVertical: 8, fontSize: 13, color: c.secondaryLabel } : undefined}
                    >
                      {j.suggestion.by?.displayName ?? "Agent"} 建议{j.suggestion.verdict === "approve" ? "通过" : "拒绝"}：{j.suggestion.reason}
                    </Text>
                  )}
                  {actions(() => review.mutate({ requestId: j.id, decision: "approve" }), { kind: "join", id: j.id, name: j.applicant.displayName })}
                </View>
              );
            }
            const s = item.s;
            return (
              <View {...card}>
                <AuthorLine author={s.requester} meta={ios ? `申请加入 ${s.space.emoji ? `${s.space.emoji} ` : ""}${s.space.name}` : `申请加入 ${s.space.emoji ?? "#"} ${s.space.name}`} />
                {s.message && <Text {...t.body}>{s.message}</Text>}
                {actions(() => spaceReview.mutate({ requestId: s.id, decision: "approve" }), { kind: "space", id: s.id, name: s.requester.displayName })}
              </View>
            );
          }}
        />
      )}
      <FormSheet open={!!rejecting} submit={{ label: "拒绝", danger: true, disabled: busy, onPress: confirmReject }} title={`拒绝 ${rejecting?.name ?? ""}`} description={rejecting?.kind === "review" ? "作者会看到你的说明。" : "对方会收到通知和你的说明。"} onClose={() => setRejecting(null)}>
        {/* The options before the text field: on a small phone the keyboard covers the bottom of this sheet, which
            fits its content (a ScrollView here would be pinned to the native sheet's bounds and slide under the header). */}
        {rejecting && rejecting.kind !== "review" && (
          ios ? (
            <InsetGroup title="重新申请">
              {REAPPLY.map((o, i) => (
                <Cell
                  key={String(o.days)}
                  title={o.label}
                  accessibilityLabel={`${o.label}${reapply === o.days ? "，已选择" : ""}`}
                  trailing={reapply === o.days ? <Symbol name="checkmark" size={17} weight="semibold" color={c.tint} /> : undefined}
                  separator={i < REAPPLY.length - 1}
                  onPress={() => { haptics.selection(); setReapply(o.days); }}
                />
              ))}
            </InsetGroup>
          ) : (
            <View className="gap-2">
              <Text className="text-sm font-medium text-foreground">
                重新申请
              </Text>
              <View className="flex-row flex-wrap gap-1.5">
                {REAPPLY.map((o) => (
                  <Chip key={String(o.days)} label={o.label} selected={reapply === o.days} onPress={() => setReapply(o.days)} />
                ))}
              </View>
            </View>
          )
        )}
        <Field label="说明（可选）" value={note} onChangeText={setNote} multiline style={{ minHeight: 72 }} maxLength={1000} placeholder="例如：请补充自我介绍后再申请" />
      </FormSheet>
    </View>
  );
}
