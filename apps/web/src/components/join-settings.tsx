import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/states";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { inputClass } from "@/components/ui/input";


/** How people join (公开 / 需审批 / 仅邀请) and up to three join questions: admin community settings and the join page. */
type Policy = "open" | "approval" | "invite";
type DraftQuestion = { kind: "text" | "choice" | "email"; prompt: string; options: string; required: boolean };
const policies: { value: Policy; label: string; hint: string }[] = [
  { value: "open", label: "公开", hint: "任何人注册后直接成为成员。" },
  { value: "approval", label: "需审批", hint: "注册后回答入群问题，管理员通过后成为成员。" },
  { value: "invite", label: "仅邀请", hint: "只有受邀邮箱或持邀请链接的人可以注册。" },
];

export function JoinSettings() {
  const queryClient = useQueryClient();
  const status = useQuery(orpc.join.status.queryOptions());
  if (!status.data) return <Skeleton className="h-40 rounded-2xl" />;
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
  const [policy, setPolicy] = useState<Policy>(initialPolicy);
  const [questions, setQuestions] = useState<DraftQuestion[]>(initialQuestions);
  const [saved, setSaved] = useState(false);
  const save = useMutation(orpc.join.updateSettings.mutationOptions({ onSuccess: () => (setSaved(true), onSaved()) }));
  const patch = (i: number, change: Partial<DraftQuestion>) => (setSaved(false), setQuestions(questions.map((q, j) => (j === i ? { ...q, ...change } : q))));

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <div className="text-sm font-medium">谁可以加入</div>
        {policies.map((p) => (
          <label key={p.value} className={cn("flex gap-3 rounded-[10px] border p-3 text-sm", policy === p.value && "border-primary bg-accent")}>
            <input type="radio" name="policy" checked={policy === p.value} onChange={() => (setSaved(false), setPolicy(p.value))} />
            <span>
              <span className="font-medium">{p.label}</span>
              <span className="block text-muted-foreground">{p.hint}</span>
            </span>
          </label>
        ))}
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="text-sm font-medium">入群问题（最多 3 个，需审批时使用）</div>
          <Button size="sm" variant="outline" disabled={questions.length >= 3} onClick={() => setQuestions([...questions, { kind: "text", prompt: "", options: "", required: true }])}>
            <Plus /> 添加问题
          </Button>
        </div>
        {questions.length === 0 && <p className="text-sm text-muted-foreground">没有问题：申请人直接提交申请。</p>}
        {questions.map((q, i) => (
          <div key={i} className="space-y-2 rounded-lg bg-muted/50 p-3 text-sm">
            <div className="flex gap-2">
              <select className="h-9 rounded-md border border-input bg-background px-2" value={q.kind} onChange={(e) => patch(i, { kind: e.target.value as DraftQuestion["kind"] })}>
                <option value="text">文本</option>
                <option value="choice">单选</option>
                <option value="email">邮箱</option>
              </select>
              <input className={inputClass} placeholder="问题，例如：你为什么想加入？" maxLength={300} value={q.prompt} onChange={(e) => patch(i, { prompt: e.target.value })} />
              <Button size="icon" variant="ghost" aria-label="删除问题" onClick={() => setQuestions(questions.filter((_, j) => j !== i))}>
                <Trash2 />
              </Button>
            </div>
            {q.kind === "choice" && (
              <textarea className={inputClass} rows={3} placeholder="选项，每行一个（至少 2 个）" value={q.options} onChange={(e) => patch(i, { options: e.target.value })} />
            )}
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={q.required} onChange={(e) => patch(i, { required: e.target.checked })} /> 必答
            </label>
          </div>
        ))}
      </div>

      {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
      <div className="flex items-center justify-end gap-3">
        {saved && <span className="text-sm text-success">已保存</span>}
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
          保存
        </Button>
      </div>
    </div>
  );
}
