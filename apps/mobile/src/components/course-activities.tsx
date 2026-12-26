import { msg, plural, t as tr } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { Image } from "@/components/photo";
import { docToText, formatClock, formatTime, isEmptyDoc, textToDoc, type Doc, type RichNode } from "@terminus/client";
import { joinPhrases } from "@terminus/i18n";
import { fileSource, orpc } from "@/lib/api";
import { isPlainDoc } from "@/lib/plain-doc";
import type { AssignmentBlock, QuizAttemptResult, QuizBlock, QuizState, Submission } from "@/lib/types";
import { pickAndUploadImage } from "@/lib/upload";
import { useColors, type SystemColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { PRESSED_OPACITY, RADIUS } from "@/lib/style";
import { ActorAvatar } from "@/components/actor";
import { RichText } from "@/components/rich-text";
import { Symbol } from "@/components/symbol";
import { Badge, Button, FormSheet, Notice } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";

/** iOS: a filled rounded block (no outline) for a quiz or assignment on the lesson page. */
const blockStyle = (c: SystemColors) => (ios ? { gap: 16, padding: 16, borderRadius: RADIUS.container, borderCurve: "continuous" as const, backgroundColor: c.secondarySystemBackground } : undefined);

/** The block's title with its SF Symbol. */
function BlockTitle({ icon, children }: { icon: string; children: string }) {
  const c = useColors();
  return (
    <View className="flex-row items-center gap-2">
      <Symbol name={icon} size={ios ? 20 : 18} color={ios ? c.secondaryLabel : c.label} />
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
  const { t, i18n } = useLingui();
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
  const quizTitle = block.title || t`Quiz`;
  const questionCount = block.questions.length;
  const passPercent = block.passPercent;
  const maxAttempts = block.maxAttempts;
  const summary = [
    plural(questionCount, { one: "# question", other: "# questions" }),
    t`Pass mark ${passPercent}`,
    maxAttempts ? plural(maxAttempts, { one: "# attempt allowed", other: "# attempts allowed" }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const bestScore = state?.bestScore;
  const score = result?.score;
  const missing = result ? Math.max(0, block.passPercent - result.score) : 0;
  const attemptsLeft = result?.attemptsLeft ?? 0;
  const attempts = state?.attempts ?? 0;
  const stateLeft = state?.attemptsLeft ?? 0;
  const attemptsLine = state
    ? joinPhrases(i18n.locale, [
        plural(attempts, { one: "Attempted # time", other: "Attempted # times" }),
        state.bestScore !== null ? t`best score ${bestScore}` : null,
        state.attemptsLeft !== null ? plural(stateLeft, { one: "# left", other: "# left" }) : null,
      ])
    : "";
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
    <View accessibilityLabel={quizTitle} className={ios ? undefined : "gap-4 rounded-xl border border-border p-4"} style={blockStyle(c)}>
      <View className="gap-1">
        <BlockTitle icon="questionmark.circle">{quizTitle}</BlockTitle>
        <Text className="text-meta text-muted-foreground" style={ios ? { fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] } : undefined}>
          {summary}
        </Text>
        {state?.passed && (
          <View className="flex-row items-center gap-1">
            <Symbol name="checkmark.circle.fill" size={15} color={c.systemGreen} />
            <Text className="text-sm font-medium text-success" style={ios ? { fontSize: 15, fontWeight: "600", color: c.systemGreen } : undefined}>
              <Trans>Passed (best score {bestScore})</Trans>
            </Text>
          </View>
        )}
      </View>
      {block.gate && !state?.passed && !teaches && <Notice>{t`Pass this quiz to unlock the lessons after it.`}</Notice>}
      {teaches && <Text className="text-xs text-muted-foreground" style={ios ? { fontSize: 13, color: c.secondaryLabel } : undefined}>{t`Instructor preview: your answers don't count toward student stats.`}</Text>}
      {block.questions.map((q, i) => {
        const r = byQuestion.get(q.id);
        const num = i + 1;
        const accepted = r?.acceptedAnswers?.join(" / ");
        const explanation = r?.explanation;
        return (
          <View key={q.id} className="gap-2">
            <View className="flex-row items-start gap-2">
              <Text className="flex-1 text-body font-medium text-foreground" style={ios ? { fontSize: 17, fontWeight: "600", color: c.label } : undefined}>
                {i + 1}. {q.prompt}
                {q.kind === "multiple" && <Text className="text-xs font-normal text-muted-foreground" style={ios ? { fontSize: 13, fontWeight: "400", color: c.secondaryLabel } : undefined}>{" "}<Trans>(select all that apply)</Trans></Text>}
              </Text>
              {r && <Symbol name={r.correct ? "checkmark.circle.fill" : "xmark.circle.fill"} size={20} color={r.correct ? c.systemGreen : c.systemRed} />}
            </View>
            {q.kind === "short" ? (
              <TextInput
                accessibilityLabel={t`Answer to question ${num}`}
                className={ios ? undefined : "h-11 rounded-lg border border-input bg-background px-3 text-body text-foreground"}
                style={ios ? { height: 44, paddingHorizontal: 12, borderRadius: RADIUS.field, borderCurve: "continuous", backgroundColor: c.tertiarySystemFill, fontSize: 17, color: c.label } : undefined}
                placeholder={t`Your answer`}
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
                            <Trans>Correct answer</Trans>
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
                      {right && <Text className="text-xs text-success"><Trans>Correct answer</Trans></Text>}
                    </Pressable>
                  );
                })}
              </View>
            )}
            {!!r?.acceptedAnswers?.length && !r.correct && (
              <Text className="text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: c.secondaryLabel } : undefined}>
                <Trans>Accepted answers: {accepted}</Trans>
              </Text>
            )}
            {r?.explanation && (
              <Text className="text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: c.secondaryLabel } : undefined}>
                <Trans>Explanation: {explanation}</Trans>
              </Text>
            )}
          </View>
        );
      })}
      {result && (
        <View
          accessibilityRole="summary"
          className={ios ? undefined : `gap-1 rounded-xl px-4 py-3 ${result.attemptPassed ? "bg-success/10" : "bg-muted"}`}
          style={ios ? { gap: 4, paddingHorizontal: 16, paddingVertical: 12, borderRadius: RADIUS.container, borderCurve: "continuous", backgroundColor: c.systemBackground } : undefined}
        >
          <View className="flex-row items-center gap-1.5">
            <Symbol name={result.attemptPassed ? "checkmark.seal.fill" : "info.circle"} fallback={result.attemptPassed ? "checkmark-circle" : undefined} size={18} color={result.attemptPassed ? c.systemGreen : c.secondaryLabel} />
            <Text className="shrink font-medium text-foreground" style={ios ? { flexShrink: 1, fontSize: 17, fontWeight: "600", color: c.label, fontVariant: ["tabular-nums"] } : undefined}>
              {result.attemptPassed ? t`Score: ${score}. You passed!` : t`Score: ${score}. ${missing} more to pass.`}
            </Text>
          </View>
          {!result.attemptPassed && (
            <Text className="text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: c.secondaryLabel } : undefined}>
              {result.attemptsLeft === 0
                ? t`You've used all your attempts. Your instructor has been notified and can reset them for you.`
                : result.attemptsLeft === null
                  ? t`You can try again.`
                  : plural(attemptsLeft, { one: "You can try # more time.", other: "You can try # more times." })}
            </Text>
          )}
          {result.certificate && (
            <View className="flex-row items-center gap-1.5">
              <Symbol name="rosette" size={16} color={c.systemGreen} />
              <Text className="shrink text-sm text-foreground" style={ios ? { flexShrink: 1, fontSize: 15, color: c.label } : undefined}>
                <Trans>You earned the course certificate. View and share it on the web.</Trans>
              </Text>
            </View>
          )}
        </View>
      )}
      {attempt.error && <Text className="text-sm text-destructive" style={ios ? { fontSize: 15, color: c.systemRed } : undefined}>{attempt.error.message}</Text>}
      <View className="flex-row flex-wrap items-center gap-3">
        {result ? (
          result.attemptsLeft !== 0 && <Button variant="outline" label={t`Try again`} onPress={() => (setResult(null), setAnswers({}))} />
        ) : (
          <Button
            label={unanswered && canTake && !outOfAttempts ? t`Submit answers (${unanswered} unanswered)` : t`Submit answers`}
            disabled={!canTake || outOfAttempts || attempt.isPending}
            onPress={() => attempt.mutate({ lessonId, blockId: block.id, answers: Object.entries(answers).map(([questionId, a]) => ({ questionId, ...a })) })}
          />
        )}
        {state && state.attempts > 0 && !result && (
          <Text className="text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: c.secondaryLabel, fontVariant: ["tabular-nums"] } : undefined}>
            {attemptsLine}
          </Text>
        )}
      </View>
      {outOfAttempts && !result && !state?.passed && <Text className="text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: c.secondaryLabel } : undefined}>{t`You've used all your attempts. Ask your instructor to reset them.`}</Text>}
      {!canTake && !teaches && <Text className="text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: c.secondaryLabel } : undefined}><Trans>Enroll in this course to take the quiz.</Trans></Text>}
    </View>
  );
}

// --- Assignment ----------------------------------------------------------------------------------

const STATUS = { draft: msg({ message: "Draft", context: "submission status" }), submitted: msg`Submitted`, reviewed: msg`Reviewed` } as const satisfies Record<Submission["status"], unknown>;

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
  content: [...(text.trim() ? textToDoc(text.trim()).content! : []), ...pictures.map((src) => ({ type: "image", attrs: { src, alt: tr`Assignment picture` } }))],
});

/** A submission with its status, feedback and comments (read-only on the phone). */
function SubmissionView({ submission: s, own }: { submission: Submission; own?: boolean }) {
  const c = useColors();
  const { t } = useLingui();
  const heading = (cm: Submission["comments"][number]) => {
    const author = cm.author.displayName;
    const drafter = cm.draftedBy?.displayName;
    if (cm.kind === "feedback") return drafter ? t`Feedback · ${author} (drafted by ${drafter})` : t`Feedback · ${author}`;
    return drafter ? t`${author} (drafted by ${drafter})` : author;
  };
  const comments = s.comments.filter((c) => c.status === "published");
  return (
    <View className={ios ? undefined : "gap-3 rounded-xl border border-border p-3"} style={ios ? { gap: 12, padding: 12, borderRadius: RADIUS.container, borderCurve: "continuous", backgroundColor: c.systemBackground } : undefined}>
      <View className="flex-row flex-wrap items-center gap-2">
        {!own && <ActorAvatar actor={s.author} size={24} />}
        <Text className="text-sm font-medium text-foreground" style={ios ? { fontSize: 15, fontWeight: "600", color: c.label } : undefined}>{own ? t`My submission` : s.author.displayName}</Text>
        <Badge tone={s.status === "reviewed" ? "success" : s.status === "submitted" && own ? "mine" : "neutral"}>{t(STATUS[s.status])}</Badge>
        {s.late && <Badge tone="danger">{t({ message: "Late", context: "submission" })}</Badge>}
        {s.submittedAt && <Text className="text-xs text-muted-foreground" style={ios ? { fontSize: 13, color: c.secondaryLabel } : undefined}>{formatTime(s.submittedAt)}</Text>}
      </View>
      <RichText doc={s.body} />
      {comments.map((cm) => (
        <View key={cm.id} className={ios ? "gap-1 rounded-lg p-3" : `gap-1 rounded-lg p-3 ${cm.kind === "feedback" ? "bg-accent/60" : "bg-muted"}`} style={ios ? { borderCurve: "continuous", backgroundColor: c.tertiarySystemFill } : undefined}>
          <Text className={ios ? undefined : "text-xs font-medium text-foreground"} style={ios ? { fontSize: 13, fontWeight: "600", color: c.label } : undefined}>
            {heading(cm)}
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
  const { t } = useLingui();
  const view = useQuery(orpc.courseOps.assignment.queryOptions({ input: { lessonId, blockId: block.id } }));
  const due = block.dueAt ? new Date(block.dueAt) : null;
  const v = view.data;
  const dueText = due ? formatTime(due) : "";
  const submissionCount = v?.submissions.length ?? 0;
  return (
    <View accessibilityLabel={block.title} className={ios ? undefined : "gap-3 rounded-xl border border-border p-4"} style={blockStyle(c)}>
      <View className="gap-1">
        <BlockTitle icon="doc.text">{block.title}</BlockTitle>
        {due && <Text className={`text-meta ${due < new Date() ? "text-destructive" : "text-muted-foreground"}`} style={ios ? { fontSize: 13, color: due < new Date() ? c.systemRed : c.secondaryLabel } : undefined}>{due < new Date() ? t`Due ${dueText} (passed)` : t`Due ${dueText}`}</Text>}
        <Text className="text-meta text-muted-foreground" style={ios ? { fontSize: 13, color: c.secondaryLabel } : undefined}>{block.visibility === "course" ? t`Classmates can see and review your submission once it's in` : t`Only instructors and TAs can see your submission`}</Text>
      </View>
      {!isEmptyDoc(block.instructions) && <RichText doc={block.instructions} />}
      {view.error && <Text className="text-sm text-destructive" style={ios ? { fontSize: 15, color: c.systemRed } : undefined}>{view.error.message}</Text>}
      {v?.teaches ? (
        <Text className="text-sm text-foreground" style={ios ? { fontSize: 15, color: c.label, fontVariant: ["tabular-nums"] } : undefined}>{plural(submissionCount, { one: "# submission received. Review it on the web.", other: "# submissions received. Review them on the web." })}</Text>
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
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const count = submissions.length;
  return (
    <View className="gap-3">
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((o) => !o)} className="min-h-11 flex-row items-center gap-1.5">
        <Symbol name={open ? "chevron.down" : "chevron.right"} size={13} weight="semibold" color={ios ? c.secondaryLabel : c.label} />
        <Text className="text-sm font-medium text-foreground" style={ios ? { fontSize: 15, fontWeight: "600", color: c.label } : undefined}>
          {t`Classmates' work (${count})`}
        </Text>
      </Pressable>
      {open && submissions.map((s) => <SubmissionView key={s.id} submission={s} />)}
    </View>
  );
}

function MyWork({ lessonId, blockId, mine, canSubmit }: { lessonId: string; blockId: string; mine: Submission | null; canSubmit: boolean }) {
  const c = useColors();
  const { t } = useLingui();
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
  const savedClock = savedAt ? formatClock(savedAt) : null;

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
        <Notice>{t`This submission has formatting or attachments. Please edit it on the web.`}</Notice>
      </View>
    );
  }
  if (!editing && mine && !ios) {
    return (
      <View className="gap-2">
        <SubmissionView submission={mine} own />
        {canSubmit && <Button small variant="ghost" className="self-start" label={t`Edit and resubmit`} onPress={() => setEditing(true)} />}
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
            style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 10, opacity: pressed ? PRESSED_OPACITY : 1 })}
          >
            <Symbol name="pencil" size={17} color={mine || hasWork ? c.secondaryLabel : c.tint} />
            <Text style={{ flex: 1, fontSize: 17, fontWeight: "600", color: mine || hasWork ? c.label : c.tint }}>{mine || hasWork ? t`Edit submission` : t`Write submission`}</Text>
            <Symbol name="chevron.right" size={13} weight="semibold" color={c.tertiaryLabel} />
          </Pressable>
        )}
        <FormSheet
          open={sheetOpen}
          title={t`Assignment`}
          submit={{ label: t`Submit`, disabled: !canSubmit || isEmptyDoc(body) || uploading || save.isPending, onPress: submit }}
          onClose={() => setSheetOpen(false)}
        >
          <View className="gap-3">
            <TextInput
              accessibilityLabel={t`My submission`}
              multiline
              editable={canSubmit && !(save.isPending && save.variables?.submit)}
              style={{ minHeight: 160, paddingHorizontal: 12, paddingVertical: 10, borderRadius: RADIUS.field, borderCurve: "continuous", backgroundColor: c.tertiarySystemFill, fontSize: 17, color: c.label, textAlignVertical: "top" }}
              placeholder={t`Write your assignment here. Drafts save automatically.`}
              placeholderTextColor={c.placeholderText}
              value={text}
              onChangeText={(value) => {
                dirty.current = true;
                setText(value);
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
                        accessibilityLabel={t`Remove picture`}
                        onPress={() => ((dirty.current = true), setPictures((p) => p.filter((x) => x !== src)))}
                        hitSlop={10}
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
            {canSubmit && <Button variant="secondary" icon={uploading ? undefined : "paperclip"} label={uploading ? t`Uploading…` : t`Add picture`} disabled={uploading || save.isPending} onPress={addPicture} />}
            <Text style={{ fontSize: 13, color: c.secondaryLabel }}>
              {save.isPending ? t`Saving…` : draftMode && savedClock ? t`Draft saved ${savedClock}` : ""}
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
        accessibilityLabel={t`My submission`}
        multiline
        editable={canSubmit && !(save.isPending && save.variables?.submit)}
        className={ios ? undefined : "min-h-32 rounded-lg border border-input bg-background px-3 py-2.5 text-body text-foreground"}
        style={[{ textAlignVertical: "top" }, ios ? { minHeight: 128, paddingHorizontal: 12, paddingVertical: 10, borderRadius: RADIUS.field, borderCurve: "continuous", backgroundColor: c.systemBackground, fontSize: 17, color: c.label } : null]}
        placeholder={t`Write your assignment here. Drafts save automatically.`}
        placeholderTextColor={ios ? c.placeholderText : "#8f8a80"}
        value={text}
        onChangeText={(value) => {
          dirty.current = true;
          setText(value);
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
                  accessibilityLabel={t`Remove picture`}
                  onPress={() => ((dirty.current = true), setPictures((p) => p.filter((x) => x !== src)))}
                  hitSlop={10}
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
        <Button label={mine && mine.status !== "draft" ? t`Resubmit` : t`Submit assignment`} disabled={!canSubmit || isEmptyDoc(body) || uploading || save.isPending} onPress={submit} />
        {canSubmit && <Button variant="outline" icon={uploading ? undefined : "photo"} label={uploading ? t`Uploading…` : t`Add picture`} disabled={uploading} onPress={addPicture} />}
        {mine && mine.status !== "draft" && <Button variant="ghost" label={t`Cancel`} onPress={() => setEditing(false)} />}
        <Text className="text-xs text-muted-foreground">{save.isPending ? t`Saving…` : draftMode && savedClock ? t`Draft saved ${savedClock}` : ""}</Text>
      </View>
      {save.error && <Text className="text-sm text-destructive">{save.error.message}</Text>}
    </View>
  );
}
