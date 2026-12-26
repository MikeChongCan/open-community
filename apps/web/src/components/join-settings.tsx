import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { msg } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";
import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@/components/ui/button";
import { Skeleton, QueryState } from "@/components/ui/states";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { inputClass } from "@/components/ui/input";


/** How people join (open / approval / invite only) and up to three join questions: admin community settings and the join page. */
type Policy = "open" | "approval" | "invite";
type DraftQuestion = { kind: "text" | "choice" | "email"; prompt: string; options: string; required: boolean };
const policies: { value: Policy; label: MessageDescriptor; hint: MessageDescriptor }[] = [
  { value: "open", label: msg({ message: "Open", context: "join policy" }), hint: msg`Anyone who signs up becomes a member right away.` },
  { value: "approval", label: msg`Approval required`, hint: msg`People answer the join questions after signing up and become members once an admin approves.` },
  { value: "invite", label: msg`Invite only`, hint: msg`Only invited emails or people with an invite link can sign up.` },
];

export function JoinSettings() {
  const queryClient = useQueryClient();
  const status = useQuery(orpc.join.status.queryOptions());
  if (!status.data) return <QueryState query={status} skeleton={<Skeleton className="h-40 rounded-xl" />} />;
  return (
    <SettingsForm
      key={status.dataUpdatedAt}
      initialPolicy={status.data.policy}
      initialQuestions={status.data.questions.map((q) => ({ kind: q.kind, prompt: q.prompt, options: q.options.join("\n"), required: q.required }))}
      onSaved={() => queryClient.invalidateQueries()}
    />
  );
}

function SettingsForm({ initialPolicy, initialQuestions, onSaved }: { initialPolicy: Policy; initialQuestions: DraftQuestion[]; onSaved: () => void }) {
  const { t } = useLingui();
  const [policy, setPolicy] = useState<Policy>(initialPolicy);
  const [questions, setQuestions] = useState<DraftQuestion[]>(initialQuestions);
  const [saved, setSaved] = useState(false);
  const save = useMutation(orpc.join.updateSettings.mutationOptions({ onSuccess: () => (setSaved(true), onSaved()) }));
  const patch = (i: number, change: Partial<DraftQuestion>) => (setSaved(false), setQuestions(questions.map((q, j) => (j === i ? { ...q, ...change } : q))));

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <div className="text-sm font-medium">
          <Trans>Who can join</Trans>
        </div>
        {policies.map((p) => (
          <label key={p.value} className={cn("flex gap-3 rounded-lg border p-3 text-sm", policy === p.value && "border-primary bg-accent/40")}>
            <input type="radio" name="policy" checked={policy === p.value} onChange={() => (setSaved(false), setPolicy(p.value))} />
            <span>
              <span className="font-medium">{t(p.label)}</span>
              <span className="block text-muted-foreground">{t(p.hint)}</span>
            </span>
          </label>
        ))}
      </div>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 text-sm font-medium">
            <Trans>Join questions (up to 3, used when approval is required)</Trans>
          </div>
          <Button size="sm" variant="outline" className="shrink-0" disabled={questions.length >= 3} onClick={() => setQuestions([...questions, { kind: "text", prompt: "", options: "", required: true }])}>
            <Plus /> <Trans>Add question</Trans>
          </Button>
        </div>
        {questions.length === 0 && <p className="text-sm text-muted-foreground"><Trans>No questions: applicants submit their request directly.</Trans></p>}
        {questions.map((q, i) => (
          <div key={i} className="space-y-2 rounded-lg bg-muted/50 p-3 text-sm">
            <div className="flex gap-2">
              <select aria-label={t`Question type`} className="h-9 rounded-lg border border-input bg-background px-2" value={q.kind} onChange={(e) => patch(i, { kind: e.target.value as DraftQuestion["kind"] })}>
                <option value="text">{t`Text`}</option>
                <option value="choice">{t`Single choice`}</option>
                <option value="email">{t`Email`}</option>
              </select>
              <input aria-label={t`Question ${i + 1}`} className={inputClass} placeholder={t`Question, e.g. Why do you want to join?`} maxLength={300} value={q.prompt} onChange={(e) => patch(i, { prompt: e.target.value })} />
              <Button size="icon" variant="ghost" aria-label={t`Delete question`} onClick={() => setQuestions(questions.filter((_, j) => j !== i))}>
                <Trash2 />
              </Button>
            </div>
            {q.kind === "choice" && (
              <textarea aria-label={t`Options`} className={inputClass} rows={3} placeholder={t`Options, one per line (at least 2)`} value={q.options} onChange={(e) => patch(i, { options: e.target.value })} />
            )}
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={q.required} onChange={(e) => patch(i, { required: e.target.checked })} /> <Trans>Required</Trans>
            </label>
          </div>
        ))}
      </div>

      {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
      <div className="flex items-center justify-end gap-3">
        {saved && <span className="text-sm text-success">
            <Trans>Saved</Trans>
          </span>}
        <Button
          disabled={save.isPending || questions.some((q) => !q.prompt.trim())}
          onClick={() =>
            save.mutate({
              policy,
              questions: questions.map((q) => ({
                kind: q.kind,
                prompt: q.prompt.trim(),
                required: q.required,
                ...(q.kind === "choice" ? { options: q.options.split("\n").map((o) => o.trim()).filter(Boolean) } : {}),
              })),
            })
          }
        >
          <Trans>Save</Trans>
        </Button>
      </div>
    </div>
  );
}
