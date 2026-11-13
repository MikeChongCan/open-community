import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { Image } from "@/components/photo";
import { docToText, formatTime, isEmptyDoc, textToDoc, type Doc, type RichNode } from "@terminus/client";
import { fileSource, orpc } from "@/lib/api";
import { isPlainDoc } from "@/lib/plain-doc";
import type { AssignmentBlock, QuizAttemptResult, QuizBlock, QuizState, Submission } from "@/lib/types";
import { pickAndUploadImage } from "@/lib/upload";
import { useColors, type SystemColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { ActorAvatar } from "@/components/actor";
import { RichText } from "@/components/rich-text";
import { Symbol } from "@/components/symbol";
import { Button, FormSheet, Notice } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";

/** iOS: a filled rounded block (no outline) for a quiz or assignment on the lesson page. */
const blockStyle = (c: SystemColors) => (ios ? { gap: 16, padding: 16, borderRadius: 14, borderCurve: "continuous" as const, backgroundColor: c.secondarySystemBackground } : undefined);

/** The block's title with its SF Symbol. */
function BlockTitle({ icon, children }: { icon: string; children: string }) {
  const c = useColors();
  return (
    <View className="flex-row items-center gap-2">
      <Symbol name={icon} size={ios ? 20 : 18} color={ios ? c.tint : c.label} />
      <Text accessibilityRole="header" className={ios ? undefined : "shrink text-h2 font-semibold text-foreground"} style={ios ? { flexShrink: 1, fontSize: 20, fontWeight: "600", color: c.label } : undefined}>
        {children}
      </Text>
    </View>
  );
}

// --- Quiz ----------------------------------------------------------------------------------------

type Answers = Record<string, { optionIds?: string[]; text?: string }>;

/**
 * A quiz block on the phone (same rules as the web): questions, pass mark and attempts left; after an attempt the
 * score and, with instant feedback, the right answers and explanations.
 */
export function QuizView({ lessonId, block, state, canTake, teaches }: { lessonId: string; block: QuizBlock; state?: QuizState; canTake: boolean; teaches: boolean }) {
  const c = useColors();
  const queryClient = useQueryClient();
  const [answers, setAnswers] = useState<Answers>({});
  const [result, setResult] = useState<QuizAttemptResult | null>(null);
  const attempt = useMutation(
    orpc.courseOps.attemptQuiz.mutationOptions({
      onSuccess: (r) => {
        if (r.attemptPassed) haptics.success();
        else haptics.warning();
        setResult(r);
        void queryClient.invalidateQueries({ queryKey: orpc.courses.key() });
      },
    }),
  );
  const outOfAttempts = state?.attemptsLeft === 0;
  const byQuestion = new Map(result?.results.map((r) => [r.questionId, r]));
  const locked = !!result || outOfAttempts || !canTake;
  const unanswered = block.questions.filter((q) => (q.kind === "short" ? !answers[q.id]?.text?.trim() : !answers[q.id]?.optionIds?.length)).length;
  const toggle = (qid: string, oid: string, multiple: boolean) => {
    haptics.selection();
    setAnswers((a) => {
      const current = a[qid]?.optionIds ?? [];
      const next = multiple ? (current.includes(oid) ? current.filter((x) => x !== oid) : [...current, oid]) : [oid];
      return { ...a, [qid]: { optionIds: next } };
    });
  };
  return (
    <View accessibilityLabel={block.title || "测验"} className={ios ? undefined : "gap-4 rounded-2xl border border-border p-4"} style={blockStyle(c)}>
      <View className="gap-1">
        <BlockTitle icon="questionmark.circle">{block.title || "测验"}</BlockTitle>
        <Text className="text-meta text-muted-foreground" style={ios ? { fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] } : undefined}>
          {block.questions.length} 题 · {block.passPercent} 分及格{block.maxAttempts ? ` · 可作答 ${block.maxAttempts} 次` : ""}
        </Text>
        {state?.passed && (
          <View className="flex-row items-center gap-1">
            <Symbol name="checkmark.circle.fill" size={15} color={c.systemGreen} />
            <Text className="text-sm font-medium text-success" style={ios ? { fontSize: 15, fontWeight: "600", color: c.systemGreen } : undefined}>
              已通过（最高 {state.bestScore} 分）
            </Text>
          </View>
        )}
      </View>
      {block.gate && !state?.passed && !teaches && <Notice>通过这个测验后，后面的课时才会解锁。</Notice>}
      {teaches && <Text className="text-xs text-muted-foreground" style={ios ? { fontSize: 13, color: c.secondaryLabel } : undefined}>讲师预览：你的作答不计入学员统计。</Text>}
      {block.questions.map((q, i) => {
        const r = byQuestion.get(q.id);
        return (
          <View key={q.id} className="gap-2">
            <View className="flex-row items-start gap-2">
              <Text className="flex-1 text-body font-medium text-foreground" style={ios ? { fontSize: 17, fontWeight: "600", color: c.label } : undefined}>
                {i + 1}. {q.prompt}
                {q.kind === "multiple" && <Text className="text-xs font-normal text-muted-foreground" style={ios ? { fontSize: 13, fontWeight: "400", color: c.secondaryLabel } : undefined}>（多选）</Text>}
              </Text>
              {r && <Symbol name={r.correct ? "checkmark.circle.fill" : "xmark.circle.fill"} size={20} color={r.correct ? c.systemGreen : c.systemRed} />}
            </View>
            {q.kind === "short" ? (
              <TextInput
                accessibilityLabel={`第 ${i + 1} 题答案`}
                className={ios ? undefined : "h-11 rounded-lg border border-input bg-background px-3 text-body text-foreground"}
                style={ios ? { height: 44, paddingHorizontal: 12, borderRadius: 10, borderCurve: "continuous", backgroundColor: c.tertiarySystemFill, fontSize: 17, color: c.label } : undefined}
                placeholder="你的答案"
                placeholderTextColor={ios ? c.placeholderText : "#8f8a80"}
                editable={!locked}
                value={answers[q.id]?.text ?? ""}
                onChangeText={(text) => setAnswers((a) => ({ ...a, [q.id]: { text } }))}
              />
            ) : (
              <View className={ios ? undefined : "gap-1.5"} style={ios ? { gap: 0 } : undefined}>
                {(q.options ?? []).map((o, oi) => {
                  const checked = answers[q.id]?.optionIds?.includes(o.id) ?? false;
                  const right = r?.correctOptionIds?.includes(o.id);
                  const multiple = q.kind === "multiple";
                  if (ios) {
                    return (
                      <Pressable
                        key={o.id}
                        accessibilityRole={multiple ? "checkbox" : "radio"}
                        accessibilityState={{ checked, disabled: locked }}
                        disabled={locked}
                        onPress={() => toggle(q.id, o.id, multiple)}
                        style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: pressed ? c.systemFill : undefined, borderTopWidth: oi ? 0.5 : 0, borderTopColor: c.separator })}
                      >
                        <Symbol
                          name={checked ? "checkmark.circle.fill" : "circle"}
                          size={22}
                          color={checked ? c.tint : c.tertiaryLabel}
                        />
                        <Text dynamicTypeRamp="body" style={{ flex: 1, fontSize: 17, color: c.label }}>
                          {o.text}
                        </Text>
                        {right && (
                          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, fontWeight: "600", color: c.systemGreen }}>
                            正确答案
                          </Text>
                        )}
                      </Pressable>
                    );
                  }
                  return (
                    <Pressable
                      key={o.id}
                      accessibilityRole={q.kind === "multiple" ? "checkbox" : "radio"}
                      accessibilityState={{ checked, disabled: locked }}
                      disabled={locked}
                      onPress={() => toggle(q.id, o.id, q.kind === "multiple")}
                      className={`min-h-11 flex-row items-center gap-3 rounded-lg border px-3 py-2 ${right ? "border-success" : checked ? "border-foreground" : "border-border"}`}
                    >
                      <View className={`size-5 items-center justify-center border ${q.kind === "multiple" ? "rounded-sm" : "rounded-full"} ${checked ? "border-foreground bg-foreground" : "border-input"}`}>
                        {checked && <Symbol name="checkmark" size={12} color={c.systemBackground} />}
                      </View>
                      <Text className="flex-1 text-sm text-foreground">{o.text}</Text>
                      {right && <Text className="text-xs text-success">正确答案</Text>}
                    </Pressable>
                  );
                })}
              </View>
            )}
            {!!r?.acceptedAnswers?.length && !r.correct && (
              <Text className="text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: c.secondaryLabel } : undefined}>
                参考答案：{r.acceptedAnswers.join(" / ")}
              </Text>
            )}
            {r?.explanation && (
              <Text className="text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: c.secondaryLabel } : undefined}>
                解析：{r.explanation}
              </Text>
            )}
          </View>
        );
      })}
      {result && (
        <View
          accessibilityRole="summary"
          className={ios ? undefined : `gap-1 rounded-xl px-4 py-3 ${result.attemptPassed ? "bg-success/10" : "bg-muted"}`}
          style={ios ? { gap: 4, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 12, borderCurve: "continuous", backgroundColor: c.systemBackground } : undefined}
        >
          <View className="flex-row items-center gap-1.5">
            <Symbol name={result.attemptPassed ? "checkmark.seal.fill" : "info.circle"} fallback={result.attemptPassed ? "checkmark-circle" : undefined} size={18} color={result.attemptPassed ? c.systemGreen : c.secondaryLabel} />
            <Text className="shrink font-medium text-foreground" style={ios ? { flexShrink: 1, fontSize: 17, fontWeight: "600", color: c.label, fontVariant: ["tabular-nums"] } : undefined}>
              得分 {result.score}，{result.attemptPassed ? "通过了" : `还差 ${Math.max(0, block.passPercent - result.score)} 分及格`}
            </Text>
          </View>
          {!result.attemptPassed && (
            <Text className="text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: c.secondaryLabel } : undefined}>
              {result.attemptsLeft === 0 ? "作答次数已用完，讲师已收到通知，可以为你重置。" : result.attemptsLeft === null ? "可以再试一次。" : `还可以再试 ${result.attemptsLeft} 次。`}
            </Text>
          )}
          {result.certificate && (
            <View className="flex-row items-center gap-1.5">
              <Symbol name="rosette" size={16} color={c.systemGreen} />
              <Text className="shrink text-sm text-foreground" style={ios ? { flexShrink: 1, fontSize: 15, color: c.label } : undefined}>
                你获得了课程证书，可以在网页版查看和分享。
              </Text>
            </View>
          )}
        </View>
      )}
      {attempt.error && <Text className="text-sm text-destructive" style={ios ? { fontSize: 15, color: c.systemRed } : undefined}>{attempt.error.message}</Text>}
      <View className="flex-row flex-wrap items-center gap-3">
        {result ? (
          result.attemptsLeft !== 0 && <Button variant="outline" label="再试一次" onPress={() => (setResult(null), setAnswers({}))} />
        ) : (
          <Button
            label={unanswered && canTake && !outOfAttempts ? `提交答案（${unanswered} 题未答）` : "提交答案"}
            disabled={!canTake || outOfAttempts || attempt.isPending}
            onPress={() => attempt.mutate({ lessonId, blockId: block.id, answers: Object.entries(answers).map(([questionId, a]) => ({ questionId, ...a })) })}
          />
        )}
        {state && state.attempts > 0 && !result && (
          <Text className="text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: c.secondaryLabel, fontVariant: ["tabular-nums"] } : undefined}>
            已作答 {state.attempts} 次{state.bestScore !== null ? `，最高 ${state.bestScore} 分` : ""}
            {state.attemptsLeft !== null ? `，还剩 ${state.attemptsLeft} 次` : ""}
          </Text>
        )}
      </View>
      {outOfAttempts && !result && !state?.passed && <Text className="text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: c.secondaryLabel } : undefined}>作答次数已用完，请联系讲师重置。</Text>}
      {!canTake && !teaches && <Text className="text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: c.secondaryLabel } : undefined}>报名这门课程后才能作答。</Text>}
    </View>
  );
}

// --- Assignment ----------------------------------------------------------------------------------

const STATUS: Record<Submission["status"], string> = { draft: "草稿", submitted: "已提交", reviewed: "已批阅" };

/** Splits a submission into its text and its pictures, when that is all it holds (the phone edits nothing richer). */
function splitDoc(doc: Doc | undefined): { text: string; pictures: string[] } | null {
  const nodes = (doc?.content ?? []) as RichNode[];
  const pictures = nodes.filter((n) => n.type === "image").map((n) => String(n.attrs?.src ?? ""));
  const rest = { type: "doc" as const, content: nodes.filter((n) => n.type !== "image") };
  if (!isPlainDoc(rest)) return null;
  return { text: docToText(rest).replace(/\n+$/, ""), pictures };
}

const joinDoc = (text: string, pictures: string[]): Doc => ({
  type: "doc",
  content: [...(text.trim() ? textToDoc(text.trim()).content! : []), ...pictures.map((src) => ({ type: "image", attrs: { src, alt: "作业图片" } }))],
});

/** A submission with its status, feedback and comments (read-only on the phone). */
function SubmissionView({ submission: s, own }: { submission: Submission; own?: boolean }) {
  const c = useColors();
  const comments = s.comments.filter((c) => c.status === "published");
  return (
    <View className={ios ? undefined : "gap-3 rounded-xl border border-border p-3"} style={ios ? { gap: 12, padding: 12, borderRadius: 12, borderCurve: "continuous", backgroundColor: c.systemBackground } : undefined}>
      <View className="flex-row flex-wrap items-center gap-2">
        {!own && <ActorAvatar actor={s.author} size={24} showLevel={false} />}
        <Text className="text-sm font-medium text-foreground" style={ios ? { fontSize: 15, fontWeight: "600", color: c.label } : undefined}>{own ? "我的作业" : s.author.displayName}</Text>
        <Text
          className={ios ? undefined : `rounded-full px-2 py-0.5 text-xs font-medium ${s.status === "reviewed" ? "bg-success/10 text-success" : s.status === "submitted" ? "bg-accent text-accent-foreground" : "bg-muted text-muted-foreground"}`}
          style={ios ? { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, fontSize: 13, fontWeight: "600", color: s.status === "reviewed" ? c.systemGreen : s.status === "submitted" ? c.systemOrange : c.secondaryLabel, backgroundColor: c.tertiarySystemFill } : undefined}
        >
          {STATUS[s.status]}
        </Text>
        {s.late && <Text className={ios ? undefined : "rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive"} style={ios ? { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, fontSize: 13, fontWeight: "600", color: c.systemRed, backgroundColor: c.tertiarySystemFill } : undefined}>逾期</Text>}
        {s.submittedAt && <Text className="text-xs text-muted-foreground" style={ios ? { fontSize: 13, color: c.secondaryLabel } : undefined}>{formatTime(s.submittedAt)}</Text>}
      </View>
      <RichText doc={s.body} />
      {comments.map((cm) => (
        <View key={cm.id} className={ios ? "gap-1 rounded-lg p-3" : `gap-1 rounded-lg p-3 ${cm.kind === "feedback" ? "bg-accent/60" : "bg-muted"}`} style={ios ? { borderCurve: "continuous", backgroundColor: c.tertiarySystemFill } : undefined}>
          <Text className={ios ? undefined : "text-xs font-medium text-foreground"} style={ios ? { fontSize: 13, fontWeight: "600", color: cm.kind === "feedback" ? c.tint : c.label } : undefined}>
            {cm.kind === "feedback" ? "反馈 · " : ""}
            {cm.author.displayName}
            {cm.draftedBy ? `（${cm.draftedBy.displayName} 起草）` : ""}
          </Text>
          <RichText doc={cm.body} />
        </View>
      ))}
    </View>
  );
}

/**
 * An assignment block: instructions and due date; the student writes plain text (with pictures), drafts save a
 * moment after typing stops, then submits; feedback shows below. Submissions with formatting are edited on the web.
 */
export function AssignmentView({ lessonId, block }: { lessonId: string; block: AssignmentBlock }) {
  const c = useColors();
  const view = useQuery(orpc.courseOps.assignment.queryOptions({ input: { lessonId, blockId: block.id } }));
  const due = block.dueAt ? new Date(block.dueAt) : null;
  const v = view.data;
  return (
    <View accessibilityLabel={block.title} className={ios ? undefined : "gap-3 rounded-2xl border border-border p-4"} style={blockStyle(c)}>
      <View className="gap-1">
        <BlockTitle icon="doc.text">{block.title}</BlockTitle>
        {due && <Text className={`text-meta ${due < new Date() ? "text-destructive" : "text-muted-foreground"}`} style={ios ? { fontSize: 13, color: due < new Date() ? c.systemRed : c.secondaryLabel } : undefined}>{formatTime(due)} 截止{due < new Date() ? "（已过）" : ""}</Text>}
        <Text className="text-meta text-muted-foreground" style={ios ? { fontSize: 13, color: c.secondaryLabel } : undefined}>{block.visibility === "course" ? "提交后同学可以看到并互评" : "只有讲师和助教能看到你的提交"}</Text>
      </View>
      {!isEmptyDoc(block.instructions) && <RichText doc={block.instructions} />}
      {view.error && <Text className="text-sm text-destructive" style={ios ? { fontSize: 15, color: c.systemRed } : undefined}>{view.error.message}</Text>}
      {v?.teaches ? (
        <Text className="text-sm text-foreground" style={ios ? { fontSize: 15, color: c.label, fontVariant: ["tabular-nums"] } : undefined}>已收到 {v.submissions.length} 份提交，请在网页版批阅。</Text>
      ) : v ? (
        <>
          {(v.canSubmit || v.mine) && <MyWork key={`${lessonId}:${block.id}`} lessonId={lessonId} blockId={block.id} mine={v.mine} canSubmit={v.canSubmit} />}
          {v.submissions.length > 0 && <Classmates submissions={v.submissions} />}
        </>
      ) : null}
    </View>
  );
}

function Classmates({ submissions }: { submissions: Submission[] }) {
  const c = useColors();
  const [open, setOpen] = useState(false);
  return (
    <View className="gap-3">
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((o) => !o)} className="min-h-11 flex-row items-center gap-1.5">
        <Symbol name={open ? "chevron.down" : "chevron.right"} size={13} weight="semibold" color={ios ? c.tint : c.label} />
        <Text className="text-sm font-medium text-foreground" style={ios ? { fontSize: 15, fontWeight: "600", color: c.tint } : undefined}>
          同学的作业（{submissions.length}）
        </Text>
      </Pressable>
      {open && submissions.map((s) => <SubmissionView key={s.id} submission={s} />)}
    </View>
  );
}

function MyWork({ lessonId, blockId, mine, canSubmit }: { lessonId: string; blockId: string; mine: Submission | null; canSubmit: boolean }) {
  const c = useColors();
  const queryClient = useQueryClient();
  const draftMode = !mine || mine.status === "draft";
  const initial = splitDoc(mine?.body);
  const [editing, setEditing] = useState(draftMode);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [text, setText] = useState(initial?.text ?? "");
  const [pictures, setPictures] = useState<string[]>(initial?.pictures ?? []);
  const [savedAt, setSavedAt] = useState<Date | null>(mine?.status === "draft" ? mine.updatedAt : null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const dirty = useRef(false);
  const submitting = useRef(false);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const save = useMutation(orpc.courseOps.saveSubmission.mutationOptions({
    // A slow autosave must finish before a newer draft or the final submission.
    scope: { id: `assignment:${lessonId}:${blockId}` },
    onSuccess: (r) => {
      queryClient.setQueryData(orpc.courseOps.assignment.queryOptions({ input: { lessonId, blockId } }).queryKey, (previous) =>
        previous ? { ...previous, mine: r } : previous,
      );
    },
  }));
  const saveDraft = save.mutate;
  const body = joinDoc(text, pictures);

  // Drafts save themselves a moment after typing stops.
  useEffect(() => {
    if (!dirty.current || !draftMode || !editing || !canSubmit) return;
    draftTimer.current = setTimeout(() => {
      if (!dirty.current || submitting.current) return;
      dirty.current = false;
      saveDraft({ lessonId, blockId, body: joinDoc(text, pictures) }, { onSuccess: (r) => setSavedAt(r.updatedAt) });
    }, 1200);
    return () => { if (draftTimer.current) clearTimeout(draftTimer.current); };
  }, [text, pictures, draftMode, editing, canSubmit, lessonId, blockId, saveDraft]);

  if (initial === null) {
    return (
      <View className="gap-2">
        {mine && <SubmissionView submission={mine} own />}
        <Notice>这份作业里有格式或附件，请在网页版修改。</Notice>
      </View>
    );
  }
  if (!editing && mine && !ios) {
    return (
      <View className="gap-2">
        <SubmissionView submission={mine} own />
        {canSubmit && <Button small variant="ghost" className="self-start" label="修改后重新提交" onPress={() => setEditing(true)} />}
      </View>
    );
  }
  const addPicture = async () => {
    setUploadError(null);
    setUploading(true);
    try {
      const upload = await pickAndUploadImage({ purpose: "assignment_submission", lessonId, blockId });
      if (upload) {
        dirty.current = true;
        setPictures((p) => [...p, upload.url]);
      }
    } catch (e) {
      setUploadError((e as Error).message);
    } finally {
      setUploading(false);
    }
  };
  const submit = () => {
    if (submitting.current || save.isPending || uploading || !canSubmit || isEmptyDoc(body)) return;
    submitting.current = true;
    if (draftTimer.current) clearTimeout(draftTimer.current);
    save.mutate(
      { lessonId, blockId, body, submit: true },
      {
        onSuccess: () => {
          haptics.success();
          dirty.current = false;
          setEditing(false);
          if (ios) setSheetOpen(false);
          void queryClient.invalidateQueries({ queryKey: orpc.courseOps.key() });
          void queryClient.invalidateQueries({ queryKey: orpc.courses.key() });
        },
        onSettled: () => { submitting.current = false; },
      },
    );
  };
  if (ios) {
    const hasWork = !!text.trim() || pictures.length > 0;
    return (
      <View className="gap-2">
        {mine && (!draftMode || !canSubmit) && <SubmissionView submission={mine} own />}
        {canSubmit && (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              if (!editing) setEditing(true);
              setSheetOpen(true);
            }}
            style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 10, opacity: pressed ? 0.6 : 1 })}
          >
            <Symbol name="pencil" size={17} color={c.tint} />
            <Text style={{ flex: 1, fontSize: 17, fontWeight: "600", color: c.tint }}>{mine || hasWork ? "编辑作业" : "写作业"}</Text>
            <Symbol name="chevron.right" size={13} weight="semibold" color={c.tertiaryLabel} />
          </Pressable>
        )}
        <FormSheet
          open={sheetOpen}
          title="作业"
          submit={{ label: "提交", disabled: !canSubmit || isEmptyDoc(body) || uploading || save.isPending, onPress: submit }}
          onClose={() => setSheetOpen(false)}
        >
          <View className="gap-3">
            <TextInput
              accessibilityLabel="我的作业"
              multiline
              editable={canSubmit && !(save.isPending && save.variables?.submit)}
              style={{ minHeight: 160, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10, borderCurve: "continuous", backgroundColor: c.tertiarySystemFill, fontSize: 17, color: c.label, textAlignVertical: "top" }}
              placeholder="在这里写你的作业，草稿会自动保存"
              placeholderTextColor={c.placeholderText}
              value={text}
              onChangeText={(t) => {
                dirty.current = true;
                setText(t);
              }}
            />
            {pictures.length > 0 && (
              <View className="flex-row flex-wrap gap-2">
                {pictures.map((src) => (
                  <View key={src}>
                    <Image source={fileSource(src)} className="size-20 rounded-lg" style={{ backgroundColor: c.tertiarySystemFill }} />
                    {canSubmit && !save.isPending && (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="移除图片"
                        onPress={() => ((dirty.current = true), setPictures((p) => p.filter((x) => x !== src)))}
                        hitSlop={8}
                        className="absolute -right-2 -top-2 size-6 items-center justify-center rounded-full"
                        style={{ backgroundColor: c.label }}
                      >
                        <Symbol name="xmark" size={11} weight="bold" color={c.systemBackground} />
                      </Pressable>
                    )}
                  </View>
                ))}
              </View>
            )}
            {uploadError && <Text style={{ fontSize: 15, color: c.systemRed }}>{uploadError}</Text>}
            {canSubmit && <Button variant="secondary" icon={uploading ? undefined : "paperclip"} label={uploading ? "上传中…" : "添加图片"} disabled={uploading || save.isPending} onPress={addPicture} />}
            <Text style={{ fontSize: 13, color: c.secondaryLabel }}>
              {save.isPending ? "保存中…" : draftMode && savedAt ? `草稿已保存 ${savedAt.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}` : ""}
            </Text>
            {save.error && <Text style={{ fontSize: 15, color: c.systemRed }}>{save.error.message}</Text>}
          </View>
        </FormSheet>
      </View>
    );
  }
  return (
    <View className="gap-2">
      <TextInput
        accessibilityLabel="我的作业"
        multiline
        editable={canSubmit && !(save.isPending && save.variables?.submit)}
        className={ios ? undefined : "min-h-32 rounded-lg border border-input bg-background px-3 py-2.5 text-body text-foreground"}
        style={[{ textAlignVertical: "top" }, ios ? { minHeight: 128, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10, borderCurve: "continuous", backgroundColor: c.systemBackground, fontSize: 17, color: c.label } : null]}
        placeholder="在这里写你的作业，草稿会自动保存"
        placeholderTextColor={ios ? c.placeholderText : "#8f8a80"}
        value={text}
        onChangeText={(t) => {
          dirty.current = true;
          setText(t);
        }}
      />
      {pictures.length > 0 && (
        <View className="flex-row flex-wrap gap-2">
          {pictures.map((src) => (
            <View key={src}>
              <Image source={fileSource(src)} className="size-20 rounded-lg bg-muted" />
              {canSubmit && !save.isPending && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="移除图片"
                  onPress={() => ((dirty.current = true), setPictures((p) => p.filter((x) => x !== src)))}
                  hitSlop={8}
                  className="absolute -right-2 -top-2 size-6 items-center justify-center rounded-full bg-foreground"
                  style={ios ? { backgroundColor: c.label } : undefined}
                >
                  <Symbol name="xmark" size={11} weight="bold" color={c.systemBackground} />
                </Pressable>
              )}
            </View>
          ))}
        </View>
      )}
      {uploadError && <Text className="text-sm text-destructive">{uploadError}</Text>}
      <View className="flex-row flex-wrap items-center gap-2">
        <Button label={mine && mine.status !== "draft" ? "重新提交" : "提交作业"} disabled={!canSubmit || isEmptyDoc(body) || uploading || save.isPending} onPress={submit} />
        {canSubmit && <Button variant="outline" icon={uploading ? undefined : "photo"} label={uploading ? "上传中…" : "添加图片"} disabled={uploading} onPress={addPicture} />}
        {mine && mine.status !== "draft" && <Button variant="ghost" label="取消" onPress={() => setEditing(false)} />}
        <Text className="text-xs text-muted-foreground">{save.isPending ? "保存中…" : draftMode && savedAt ? `草稿已保存 ${savedAt.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}` : ""}</Text>
      </View>
      {save.error && <Text className="text-sm text-destructive">{save.error.message}</Text>}
    </View>
  );
}
