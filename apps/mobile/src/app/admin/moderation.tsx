import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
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
import { Badge, Button, Chip, ChipRow, EmptyState, ErrorState, Field, FormSheet, Notice, SkeletonRows } from "@/components/ui";
import { useColors } from "@/lib/colors";
import { RADIUS } from "@/lib/style";
import { pageError } from "@/lib/screen-state";

const ios = process.env.EXPO_OS === "ios";

// Segments of one control on a phone: keep them short.
const TABS = {
  posts: msg({ message: "To review", comment: "Moderation tab: held posts and comments" }),
  join: msg({ message: "Join requests", comment: "Moderation tab" }),
  spaces: msg({ message: "Space requests", comment: "Moderation tab" }),
} as const;
type Tab = keyof typeof TABS;
const REAPPLY = [
  { days: 30, label: msg`Can reapply after 30 days` },
  { days: 7, label: msg`After 7 days` },
  { days: 0, label: msg`Anytime` },
  { days: null, label: msg`Can't reapply` },
] as const;

type Decision = { kind: "review" | "join" | "space"; id: string; name: string };

/**
 * The moderation queue on the phone (admins and moderators): approve or reject held posts and comments, community join
 * applications and private-space requests. Reports, the log, settings and everything else stay on the web.
 */
export default function ModerationQueue() {
  const { t } = useLingui();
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
  const decide = useMutation(
    orpc.moderation.decide.mutationOptions({
      onSuccess: (r) => done(r.status === "approved" ? t`Approved. The content is now published.` : t`Rejected. The author will see your note.`),
      onError,
    }),
  );
  const review = useMutation(
    orpc.join.review.mutationOptions({ onSuccess: (_, v) => done(v.decision === "approve" ? t`Join request approved` : t`Join request rejected`), onError }),
  );
  const spaceReview = useMutation(
    orpc.spaces.reviewJoinRequest.mutationOptions({
      onSuccess: (_, v) => done(v.decision === "approve" ? t`Approved. They've joined the space.` : t`Rejected`),
      onError,
    }),
  );
  const busy = decide.isPending || review.isPending || spaceReview.isPending;
  const c = useColors();
  // iOS: each item is its own rounded group on the grouped background (no outlines); text in system colors.
  const card = ios
    ? { style: { gap: 10, marginHorizontal: 16, padding: 16, borderRadius: RADIUS.container, borderCurve: "continuous" as const, backgroundColor: c.secondarySystemGroupedBackground } }
    : { className: "gap-2 rounded-xl border border-border p-4" };
  const ty = ios
    ? {
        title: { style: { fontSize: 17, fontWeight: "600" as const, color: c.label }, dynamicTypeRamp: "headline" as const },
        body: { style: { fontSize: 15, lineHeight: 20, color: c.label }, dynamicTypeRamp: "subheadline" as const },
        label: { style: { fontSize: 13, color: c.secondaryLabel }, dynamicTypeRamp: "footnote" as const },
      }
    : { title: { className: "font-medium text-foreground" }, body: { className: "text-sm text-foreground" }, label: { className: "text-xs text-muted-foreground" } };
  const pill = (key: string, text: string, danger?: boolean) => (
    <Badge key={key} tone={danger ? "danger" : "neutral"}>
      {text}
    </Badge>
  );
  // Joins a short list of names ("a, b, c"); Chinese uses its enumeration comma.
  const listSep = t({ message: ", ", context: "list separator", comment: "Separator between items in a short inline list" });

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
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 4 }}>
        <Capsule size="regular" prominent icon="checkmark" label={t`Approve`} disabled={busy} onPress={approve} />
        <Capsule size="regular" destructive icon="xmark" label={t`Reject…`} disabled={busy} onPress={() => openReject(reject)} />
      </View>
    ) : (
      <View className="flex-row flex-wrap gap-2">
        <Button small label={t`Approve`} disabled={busy} onPress={approve} />
        <Button small variant="outline" label={t`Reject…`} disabled={busy} onPress={() => openReject(reject)} />
      </View>
    );

  const webHint = t`Handle reports, the moderation log and rule settings on the Moderation page on the web.`;
  const header = ios ? (
    <View style={{ gap: 10, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 }}>
      <Segmented label={t`Moderation queue`} options={(Object.keys(TABS) as Tab[]).map((k) => [k, t(TABS[k])] as [Tab, string])} value={tab} onChange={setTab} />
      <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, paddingHorizontal: 16 }}>
        {webHint}
      </Text>
    </View>
  ) : (
    <View className="gap-3 pb-2">
      <ChipRow>
        {(Object.keys(TABS) as Tab[]).map((k) => (
          <Chip key={k} label={t(TABS[k])} selected={tab === k} onPress={() => setTab(k)} />
        ))}
      </ChipRow>
      <Text className="text-meta text-muted-foreground">{webHint}</Text>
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
  const empty = tab === "posts" ? t`No content waiting for review` : tab === "join" ? t`No new join requests` : t`No new space requests`;
  const reasons = [...new Set(reports.map((r) => REPORT_REASONS[r.reason]))].join(listSep);

  return (
    <View className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemGroupedBackground } : undefined}>
      <Stack.Screen options={{ headerShown: true, title: t`Moderation queue`, ...(ios ? { headerTransparent: true, headerStyle: { backgroundColor: "transparent" } } : {}) }} />
      {me.data && !staff && tab !== "spaces" ? (
        <EmptyState title={t`Only admins and moderators can use the moderation queue`} action={{ label: t`Back to home`, onPress: () => router.replace("/") }} />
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
                  <Notice tone="accent">
                    {plural(reports.length, {
                      one: `# more report is waiting (${reasons}). Please handle it on the web.`,
                      other: `# more reports are waiting (${reasons}). Please handle them on the web.`,
                    })}
                  </Notice>
                </View>
              )}
            </>
          }
          ListEmptyComponent={
            pageError(query) ? (
              <ErrorState error={query.error} onRetry={() => query.refetch()} />
            ) : query.isPending ? (
              <SkeletonRows of={query} />
            ) : (
              <EmptyState title={empty} description={t`You'll be notified of new requests.`} />
            )
          }
          renderItem={({ item }) => {
            if (item.kind === "review") {
              const r = item.r;
              const time = formatRelative(r.createdAt);
              const words = r.matchedWords.join(listSep);
              return (
                <View {...card}>
                  <AuthorLine author={r.author} meta={r.subjectType === "post" ? t`Post · ${time}` : t`Comment · ${time}`} />
                  <View className="flex-row flex-wrap gap-1">
                    {r.reasons.map((x) => pill(x, REVIEW_REASONS[x]))}
                    {r.matchedWords.length > 0 && pill("matched", t`Matched: ${words}`, true)}
                  </View>
                  {r.content?.title && <Text {...ty.title}>{r.content.title}</Text>}
                  <Text numberOfLines={6} {...ty.body} onPress={() => r.content && router.push({ pathname: "/posts/[postId]", params: { postId: r.content.postId } })}>
                    {r.content?.deleted ? t`(Deleted by the author)` : (r.content?.excerpt ?? "")}
                  </Text>
                  {actions(() => decide.mutate({ reviewId: r.id, decision: "approve" }), { kind: "review", id: r.id, name: r.author.displayName })}
                </View>
              );
            }
            if (item.kind === "join") {
              const j = item.j;
              const time = formatRelative(j.createdAt);
              const by = j.suggestion?.by?.displayName ?? "Agent";
              const reason = j.suggestion?.reason ?? "";
              return (
                <View {...card}>
                  <AuthorLine author={j.applicant} meta={t`Requested to join the community · ${time}`} />
                  {j.answers.map((a) => (
                    <View key={a.questionId} className="gap-0.5">
                      <Text {...ty.label}>{a.prompt}</Text>
                      <Text {...ty.body}>{a.answer || t`(No answer)`}</Text>
                    </View>
                  ))}
                  {j.suggestion && (
                    <Text
                      className={ios ? undefined : "rounded-lg bg-muted px-3 py-2 text-meta text-muted-foreground"}
                      style={ios ? { overflow: "hidden", borderRadius: RADIUS.control, backgroundColor: c.tertiarySystemFill, paddingHorizontal: 12, paddingVertical: 8, fontSize: 13, color: c.secondaryLabel } : undefined}
                    >
                      {j.suggestion.verdict === "approve" ? t`${by} suggests approving: ${reason}` : t`${by} suggests rejecting: ${reason}`}
                    </Text>
                  )}
                  {actions(() => review.mutate({ requestId: j.id, decision: "approve" }), { kind: "join", id: j.id, name: j.applicant.displayName })}
                </View>
              );
            }
            const s = item.s;
            const space = ios ? `${s.space.emoji ? `${s.space.emoji} ` : ""}${s.space.name}` : `${s.space.emoji ?? "#"} ${s.space.name}`;
            return (
              <View {...card}>
                <AuthorLine author={s.requester} meta={t`Requested to join ${space}`} />
                {s.message && <Text {...ty.body}>{s.message}</Text>}
                {actions(() => spaceReview.mutate({ requestId: s.id, decision: "approve" }), { kind: "space", id: s.id, name: s.requester.displayName })}
              </View>
            );
          }}
        />
      )}
      <FormSheet
        open={!!rejecting}
        submit={{ label: t`Reject`, danger: true, disabled: busy, onPress: confirmReject }}
        title={rejecting ? t`Reject ${rejecting.name}` : t`Reject`}
        description={rejecting?.kind === "review" ? t`The author will see your note.` : t`They'll get a notification with your note.`}
        onClose={() => setRejecting(null)}
      >
        {/* The options before the text field: on a small phone the keyboard covers the bottom of this sheet, which
            fits its content (a ScrollView here would be pinned to the native sheet's bounds and slide under the header). */}
        {rejecting && rejecting.kind !== "review" && (
          ios ? (
            <InsetGroup title={t`Reapplying`}>
              {REAPPLY.map((o, i) => {
                const label = t(o.label);
                return (
                  <Cell
                    key={String(o.days)}
                    title={label}
                    accessibilityLabel={reapply === o.days ? t`${label}, selected` : label}
                    trailing={reapply === o.days ? <Symbol name="checkmark" size={17} weight="semibold" color={c.tint} /> : undefined}
                    separator={i < REAPPLY.length - 1}
                    onPress={() => { haptics.selection(); setReapply(o.days); }}
                  />
                );
              })}
            </InsetGroup>
          ) : (
            <View className="gap-2">
              <Text className="text-sm font-medium text-foreground">{t`Reapplying`}</Text>
              <View className="flex-row flex-wrap gap-1.5">
                {REAPPLY.map((o) => (
                  <Chip key={String(o.days)} label={t(o.label)} selected={reapply === o.days} onPress={() => setReapply(o.days)} />
                ))}
              </View>
            </View>
          )
        )}
        <Field
          label={t`Note (optional)`}
          value={note}
          onChangeText={setNote}
          multiline
          style={{ minHeight: 72 }}
          maxLength={1000}
          placeholder={t`For example: please add an introduction before reapplying`}
        />
      </FormSheet>
    </View>
  );
}
