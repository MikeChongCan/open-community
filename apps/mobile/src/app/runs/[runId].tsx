import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { cloneElement, useState, type ReactElement } from "react";
import { Linking, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { ADMISSION_LABELS, FORM_LABELS, PHASE_LABELS, RUN_STATUS_LABELS, runDates, seatsText, weekDates } from "@terminus/client";
import { baseUrl, orpc } from "@/lib/api";
import { useColors, useGroupedHeader } from "@/lib/colors";
import { confirmAction } from "@/lib/confirm";
import { haptics } from "@/lib/haptics";
import type { RunDetail } from "@/lib/types";
import { EventRow } from "@/components/events";
import { Cell, EmojiTile, InsetGroup } from "@/components/inset-grouped";
import { Capsule } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { Button, EmptyState, FormSheet, Heading, IconTile, Notice, RestrictedAction, SkeletonRows } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";

type Question = RunDetail["applicationQuestions"][number];

/** Text and 1–5 rating answers (applications, reflections, the survey). */
function Answers({ questions, values, onChange }: { questions: Question[]; values: Record<string, string>; onChange: (id: string, v: string) => void }) {
  const c = useColors();
  return (
    <View className="gap-4">
      {questions.map((q) => (
        <View key={q.id} className="gap-1.5">
          <Text className="text-sm font-medium text-foreground" style={ios ? { fontSize: 15, fontWeight: "600", color: c.label } : undefined}>
            {q.prompt}
            {q.required ? <Text className="text-destructive" style={ios ? { color: c.systemRed } : undefined}> *</Text> : null}
          </Text>
          {q.kind === "rating" ? (
            <View className="flex-row gap-2">
              {[1, 2, 3, 4, 5].map((n) => (
                <Pressable
                  key={n}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: values[q.id] === String(n) }}
                  onPress={() => (haptics.selection(), onChange(q.id, String(n)))}
                  className={ios ? undefined : `size-11 items-center justify-center rounded-lg border ${values[q.id] === String(n) ? "border-foreground bg-foreground" : "border-input"}`}
                  style={ios ? { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: values[q.id] === String(n) ? c.tint : c.tertiarySystemFill } : undefined}
                >
                  <Text
                    className={values[q.id] === String(n) ? "text-background" : "text-foreground"}
                    style={ios ? { fontSize: 17, fontWeight: "600", fontVariant: ["tabular-nums"], color: values[q.id] === String(n) ? "#FFFFFF" : c.label } : undefined}
                  >
                    {n}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : (
            <TextInput
              accessibilityLabel={q.prompt}
              multiline
              className={ios ? undefined : "min-h-20 rounded-lg border border-input bg-background px-3 py-2.5 text-body text-foreground"}
              style={[{ textAlignVertical: "top" }, ios ? { minHeight: 80, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10, borderCurve: "continuous", backgroundColor: c.tertiarySystemFill, fontSize: 17, color: c.label } : null]}
              placeholderTextColor={ios ? c.placeholderText : "#8f8a80"}
              value={values[q.id] ?? ""}
              onChangeText={(v) => onChange(q.id, v)}
            />
          )}
        </View>
      ))}
    </View>
  );
}

const complete = (questions: Question[], values: Record<string, string>) => questions.every((q) => !q.required || !!values[q.id]?.trim());
const toAnswers = (values: Record<string, string>) => Object.entries(values).map(([questionId, answer]) => ({ questionId, answer: answer.trim() }));

/**
 * A run (cohort, Maven-style) on the phone: dates, seats, my place, and enroll / apply / leave; for people in it, the
 * weekly timeline (modules, events, replays), the discussion space and the reflections.
 */
export default function Run() {
  const c = useColors();
  const groupedHeader = useGroupedHeader();
  const { runId } = useLocalSearchParams<{ runId: string }>();
  const queryClient = useQueryClient();
  const run = useQuery({ ...orpc.courseRuns.get.queryOptions({ input: { runId } }), retry: false });
  const [applying, setApplying] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const onSuccess = (r: RunDetail) => {
    haptics.success();
    queryClient.setQueryData(orpc.courseRuns.get.queryKey({ input: { runId } }), r);
    void queryClient.invalidateQueries({ queryKey: orpc.courseRuns.key() });
    void queryClient.invalidateQueries({ queryKey: orpc.courses.key() });
  };
  const enroll = useMutation(orpc.courseRuns.enroll.mutationOptions({ onSuccess }));
  const apply = useMutation(orpc.courseRuns.apply.mutationOptions({ onSuccess: (r) => (onSuccess(r), setApplying(false)) }));
  const leave = useMutation(orpc.courseRuns.leave.mutationOptions({ onSuccess }));
  const r = run.data;
  if (run.isError) {
    return (
      <View className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemGroupedBackground } : undefined}>
        <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: "班级" }} />
        <EmptyState icon="person.3" title="找不到这一期" description="它可能已被删除，或者只对受邀的人可见。" />
      </View>
    );
  }
  if (!r) {
    return (
      <View className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemGroupedBackground } : undefined}>
        <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: "班级" }} />
        <SkeletonRows />
      </View>
    );
  }
  const status = r.viewer.status;
  const inRun = status === "enrolled" || r.teaches;
  const error = enroll.error ?? leave.error;
  const leaveLabel = status === "enrolled" ? "退出这一期" : status === "applied" ? "撤回申请" : "退出候补";
  const openCourse = () => router.push({ pathname: "/courses/[courseId]", params: { courseId: r.courseId } });
  const canEnroll = !r.enrollGate && !inRun && status !== "applied" && status !== "waitlisted" && r.enrollmentOpen;
  const enrollLabel = r.admission === "application" ? "申请加入" : r.full ? "加入候补" : "报名这一期";
  const onEnroll = () => (r.admission === "application" ? setApplying(true) : enroll.mutate({ runId }));
  const canLeave = (status === "enrolled" || status === "applied" || status === "waitlisted") && !r.teaches;
  const onLeave = () => confirmAction(`${leaveLabel}？`, status === "enrolled" ? "你会离开这一期的讨论和活动。" : undefined, leaveLabel, () => leave.mutate({ runId }));
  const applySheet = (
    <FormSheet
      open={applying}
      title="申请加入"
      submit={{ label: "提交", disabled: !complete(r.applicationQuestions, answers) || apply.isPending, onPress: () => apply.mutate({ runId, answers: toAnswers(answers) }) }}
      description="讲师看过你的回答后会通知你结果。"
      onClose={() => setApplying(false)}
    >
      <Answers questions={r.applicationQuestions} values={answers} onChange={(id, v) => setAnswers((a) => ({ ...a, [id]: v }))} />
      {apply.error && <Text className="text-sm text-destructive" style={ios ? { fontSize: 15, color: c.systemRed } : undefined}>{apply.error.message}</Text>}
    </FormSheet>
  );

  if (ios) {
    const foot = { fontSize: 15, color: c.secondaryLabel, fontVariant: ["tabular-nums" as const] };
    return (
      <ScrollView contentInsetAdjustmentBehavior="automatic" automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" style={{ flex: 1, backgroundColor: c.systemGroupedBackground }} contentContainerStyle={{ gap: 28, paddingTop: 8, paddingBottom: 40 }}>
        <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: r.title }} />
        <InsetGroup>
          <Cell
            leading={r.courseEmoji ? <EmojiTile emoji={r.courseEmoji} /> : <IconTile icon="book.fill" color={c.systemOrange} />}
            inset={57}
            title={r.courseName}
            chevron
            separator={false}
            onPress={openCourse}
          />
        </InsetGroup>
        <View style={{ gap: 6, paddingHorizontal: 20 }}>
          <Text dynamicTypeRamp="subheadline" style={foot}>
            {runDates(r)} · {r.weekCount} 周 · {PHASE_LABELS[r.phase]}
          </Text>
          <Text dynamicTypeRamp="subheadline" style={foot}>
            {ADMISSION_LABELS[r.admission]} · {seatsText(r)}
          </Text>
          {status && (
            <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontWeight: "600", color: c.label }}>
              我的状态：{RUN_STATUS_LABELS[status]}
            </Text>
          )}
          {r.refundPolicy && (
            <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>
              退款说明：{r.refundPolicy}
            </Text>
          )}
        </View>
        {(r.application?.reviewNote || (r.enrollGate && !inRun && status !== "applied" && status !== "waitlisted") || canEnroll || canLeave || error) && (
          <View style={{ gap: 12, paddingHorizontal: 16 }}>
            {r.application?.reviewNote && <Notice>讲师备注：{r.application.reviewNote}</Notice>}
            {r.enrollGate && !inRun && status !== "applied" && status !== "waitlisted" && <RestrictedAction title="暂时不能报名" reason={r.enrollGate.reason} blocked="报名" />}
            {(canEnroll || canLeave) && (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 4 }}>
                {canEnroll && <Capsule prominent label={enrollLabel} disabled={enroll.isPending} onPress={onEnroll} />}
                {canLeave && <Capsule destructive label={leaveLabel} disabled={leave.isPending} onPress={onLeave} />}
              </View>
            )}
            {error && (
              <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed, paddingHorizontal: 4 }}>
                {error.message}
              </Text>
            )}
          </View>
        )}
        {inRun && (r.spaceId || r.calendarFeedPath) && (
          <InsetGroup>
            {r.spaceId && (
              <Cell
                leading={<IconTile icon="bubble.left.and.bubble.right.fill" color={c.systemGreen} />}
                inset={57}
                title="班级讨论"
                chevron
                separator={!!r.calendarFeedPath}
                onPress={() => router.push({ pathname: "/spaces/[spaceId]", params: { spaceId: r.spaceId! } })}
              />
            )}
            {r.calendarFeedPath && (
              <Cell leading={<IconTile icon="calendar.badge.plus" color={c.systemRed} />} inset={57} title="订阅日历" chevron separator={false} onPress={() => Linking.openURL(`${baseUrl}${r.calendarFeedPath}`)} />
            )}
          </InsetGroup>
        )}
        {r.forms.some((f) => f.open) && status === "enrolled" && r.viewer.role === "student" && <Forms run={r} onSaved={onSuccess} />}
        {r.weeks.map((w) => {
          const rows = [
            ...(w.title || w.description
              ? [
                  <View key="about" style={{ gap: 2, paddingHorizontal: 16, paddingVertical: 11, borderBottomWidth: w.sections.length || w.events.length ? 0.5 : 0, borderBottomColor: c.separator }}>
                    {w.title && (
                      <Text dynamicTypeRamp="headline" style={{ fontSize: 17, fontWeight: "600", color: c.label }}>
                        {w.title}
                      </Text>
                    )}
                    {w.description && (
                      <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
                        {w.description}
                      </Text>
                    )}
                  </View>,
                ]
              : []),
            ...w.sections.map((s) => (
              <Cell key={`s:${s.id}`} leading={<Symbol name="book.closed" size={20} color={c.systemOrange} />} inset={48} title={s.title} />
            )),
            ...w.events.flatMap((e) => [
              <EventRow key={`e:${e.id}`} event={e} />,
              ...(e.ended && e.recordingUrl ? [<Cell key={`r:${e.id}`} leading={<Symbol name="play.circle" size={20} color={c.tint} />} inset={48} title="看回放" chevron onPress={() => Linking.openURL(e.recordingUrl!)} />] : []),
            ]),
          ] as ReactElement<{ separator?: boolean }>[];
          // No hairline under the group's last cell.
          const last = rows.length - 1;
          if (last >= 0 && rows[last]!.key !== "about") rows[last] = cloneElement(rows[last]!, { separator: false });
          return (
            <InsetGroup key={w.number} title={`第 ${w.number} 周 · ${weekDates(w)}`}>
              {rows.length ? rows : <Cell title="这一周还没有安排" muted separator={false} />}
            </InsetGroup>
          );
        })}
        {r.outside.length > 0 && (
          <InsetGroup title="其他活动">
            {r.outside.map((e, i) => (
              <EventRow key={e.id} event={e} separator={i < r.outside.length - 1} />
            ))}
          </InsetGroup>
        )}
        {applySheet}
      </ScrollView>
    );
  }

  return (
    <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-5 p-4 pb-12">
      <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: r.title }} />
      <View className="gap-1.5">
        <Text className="text-meta text-muted-foreground" onPress={openCourse}>
          {r.courseEmoji ? `${r.courseEmoji} ` : ""}
          {r.courseName}
        </Text>
        <Heading>{r.title}</Heading>
        <Text className="text-sm text-muted-foreground">
          {runDates(r)} · {r.weekCount} 周 · {PHASE_LABELS[r.phase]}
        </Text>
        <Text className="text-sm text-muted-foreground">
          {ADMISSION_LABELS[r.admission]} · {seatsText(r)}
        </Text>
        {status && <Text className="text-sm font-medium text-foreground">我的状态：{RUN_STATUS_LABELS[status]}</Text>}
      </View>
      {r.application?.reviewNote && <Notice>讲师备注：{r.application.reviewNote}</Notice>}
      {r.enrollGate && !inRun && status !== "applied" && status !== "waitlisted" && <RestrictedAction title="暂时不能报名" reason={r.enrollGate.reason} blocked="报名" />}
      {canEnroll && <Button label={enrollLabel} disabled={enroll.isPending} onPress={onEnroll} />}
      {canLeave && <Button variant="outline" label={leaveLabel} disabled={leave.isPending} onPress={onLeave} />}
      {r.refundPolicy && <Text className="text-meta text-muted-foreground">退款说明：{r.refundPolicy}</Text>}
      {error && <Text className="text-sm text-destructive">{error.message}</Text>}

      {inRun && (
        <View className="flex-row flex-wrap gap-2">
          {r.spaceId && <Button small variant="outline" icon="bubble.left.and.bubble.right" label="班级讨论" onPress={() => router.push({ pathname: "/spaces/[spaceId]", params: { spaceId: r.spaceId! } })} />}
          {r.calendarFeedPath && <Button small variant="ghost" icon="calendar" label="订阅日历" onPress={() => Linking.openURL(`${baseUrl}${r.calendarFeedPath}`)} />}
        </View>
      )}

      {/* Reflections are the students'; instructors and TAs read them on the web. */}
      {r.forms.some((f) => f.open) && status === "enrolled" && r.viewer.role === "student" && <Forms run={r} onSaved={onSuccess} />}

      <View className="gap-3">
        <Text className="text-h2 font-semibold text-foreground">课表</Text>
        {r.weeks.map((w) => (
          <View key={w.number} className="gap-2 rounded-2xl border border-border p-4">
            <Text className="text-xs font-medium text-muted-foreground">
              第 {w.number} 周 · {weekDates(w)}
            </Text>
            {w.title && <Text className="text-body font-semibold text-foreground">{w.title}</Text>}
            {w.description && <Text className="text-sm text-muted-foreground">{w.description}</Text>}
            {w.sections.map((s) => (
              <View key={s.id} className="flex-row items-center gap-1.5">
                <Symbol name="book" size={14} color={c.label} />
                <Text className="shrink text-sm text-foreground">{s.title}</Text>
              </View>
            ))}
            {w.events.map((e) => (
              <View key={e.id} className="gap-1">
                <EventRow event={e} />
                {e.ended && e.recordingUrl && <Button small variant="ghost" className="self-start" icon="play.fill" label="看回放" onPress={() => Linking.openURL(e.recordingUrl!)} />}
              </View>
            ))}
          </View>
        ))}
        {r.outside.length > 0 && (
          <View className="gap-2">
            <Text className="text-xs font-medium text-muted-foreground">其他活动</Text>
            {r.outside.map((e) => (
              <EventRow key={e.id} event={e} />
            ))}
          </View>
        )}
      </View>

      {applySheet}
    </ScrollView>
  );
}

/** Open reflections and the survey: answer or revise. */
function Forms({ run, onSaved }: { run: RunDetail; onSaved: (r: RunDetail) => void }) {
  const c = useColors();
  const [kind, setKind] = useState<RunDetail["forms"][number]["kind"] | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const respond = useMutation(orpc.courseRuns.respond.mutationOptions({ onSuccess: (r) => (onSaved(r), setKind(null)) }));
  const form = run.forms.find((f) => f.kind === kind);
  const open = run.forms.filter((f) => f.open);
  const start = (f: RunDetail["forms"][number]) => {
    setValues(Object.fromEntries((f.response?.answers ?? []).map((a) => [a.questionId, a.answer])));
    setKind(f.kind);
  };
  const sheet = (
    <FormSheet
      open={!!form}
      title={form ? FORM_LABELS[form.kind] : ""}
      submit={{ label: "提交", disabled: !form || !complete(form.questions, values) || respond.isPending, onPress: () => form && respond.mutate({ runId: run.id, kind: form.kind, answers: toAnswers(values) }) }}
      onClose={() => setKind(null)}
    >
      {form && (
        <>
          <Answers questions={form.questions} values={values} onChange={(id, v) => setValues((a) => ({ ...a, [id]: v }))} />
          {respond.error && <Text className="text-sm text-destructive" style={ios ? { fontSize: 15, color: c.systemRed } : undefined}>{respond.error.message}</Text>}
        </>
      )}
    </FormSheet>
  );
  if (ios) {
    return (
      <InsetGroup title="反思">
        {open.map((f, i) => (
          <Cell
            key={f.kind}
            leading={<IconTile icon={f.response ? "checkmark" : "square.and.pencil"} color={f.response ? c.systemGreen : c.tint} />}
            inset={57}
            title={FORM_LABELS[f.kind]}
            subtitle={f.response ? "已提交，可以修改" : `${f.questions.length} 个问题`}
            trailing={
              <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.tint }}>
                {f.response ? "修改" : "填写"}
              </Text>
            }
            separator={i < open.length - 1}
            onPress={() => start(f)}
          />
        ))}
        {sheet}
      </InsetGroup>
    );
  }
  return (
    <View className="gap-2">
      <Text className="text-h2 font-semibold text-foreground">反思</Text>
      {open.map((f) => (
          <View key={f.kind} className="flex-row items-center gap-3 rounded-2xl border border-border p-4">
            <View className="flex-1">
              <Text className="font-medium text-foreground">{FORM_LABELS[f.kind]}</Text>
              <Text className="text-meta text-muted-foreground">{f.response ? "已提交，可以修改" : `${f.questions.length} 个问题`}</Text>
            </View>
            <Button
              small
              variant={f.response ? "outline" : "primary"}
              label={f.response ? "修改" : "填写"}
              onPress={() => start(f)}
            />
          </View>
        ))}
      {sheet}
    </View>
  );
}
