import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { Clock, Lock } from "lucide-react";
import { useState, type FormEvent } from "react";
import { OtherCommunities } from "@/components/community-switcher";
import { FieldInput, type FieldValue } from "@/components/members";
import { Button } from "@/components/ui/button";
import { authClient, errorCode, orpc } from "@/lib/api";
import { inputClass } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/states";

export const Route = createFileRoute("/pending")({
  beforeLoad: async () => {
    const { data } = await authClient.getSession();
    if (!data) throw redirect({ to: "/login" });
  },
  component: Pending,
});

const date = (d: Date) => d.toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" });

/** Where people wait before they are members: join questions, "等待审批", a rejection, or a ban. */
function Pending() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const status = useQuery({ ...orpc.join.status.queryOptions(), retry: false, refetchInterval: 60_000 });
  const signOut = async () => {
    await authClient.signOut();
    queryClient.clear();
    navigate({ to: "/login" });
  };

  let body: React.ReactNode = <Skeleton className="h-32 rounded-2xl" />;
  if (errorCode(status.error) === "BANNED") {
    body = (
      <Notice icon={<Lock className="size-5" />} title="你已无法访问这个社区">
        管理员已将你移出社区，无法再次申请加入。如有疑问，请联系社区管理员。
      </Notice>
    );
  } else if (status.error) {
    body = <p className="text-sm text-destructive">{status.error.message}</p>;
  } else if (status.data) {
    const { policy, memberStatus, questions, request } = status.data;
    const canReapply = request?.status === "rejected" && request.reapplyAfter !== null && request.reapplyAfter <= new Date();
    if (memberStatus === "active") {
      body = (
        <Notice icon={<Clock className="size-5" />} title="你已经是成员了">
          <Button size="sm" className="mt-3" onClick={() => (queryClient.clear(), navigate({ to: "/" }))}>
            进入社区
          </Button>
        </Notice>
      );
    } else if (request?.status === "pending") {
      body = (
        <Notice icon={<Clock className="size-5" />} title="等待审批">
          你的入群申请已于 {date(request.createdAt)} 提交，管理员审核后会通知你。
          {request.answers.length > 0 && (
            <dl className="mt-4 space-y-2 text-left">
              {request.answers.map((a) => (
                <div key={a.questionId}>
                  <dt className="text-xs text-muted-foreground">{a.prompt}</dt>
                  <dd className="text-sm text-foreground">{a.answer}</dd>
                </div>
              ))}
            </dl>
          )}
        </Notice>
      );
    } else if (request?.status === "rejected" && !canReapply) {
      body = (
        <Notice icon={<Lock className="size-5" />} title="申请未通过">
          {request.reviewNote && <p className="mb-2 rounded-lg bg-muted p-3 text-left text-foreground">管理员备注：{request.reviewNote}</p>}
          {request.reapplyAfter ? `你可以在 ${date(request.reapplyAfter)} 之后重新申请。` : "这个社区不再接受你的申请。"}
        </Notice>
      );
    } else if (policy === "invite") {
      body = (
        <Notice icon={<Lock className="size-5" />} title="仅限邀请加入">
          这个社区只接受受邀成员。请向管理员索取邀请链接，打开链接即可加入。
        </Notice>
      );
    } else {
      body = <ApplyForm questions={questions} fields={status.data.profileFields} rejectedNote={request?.status === "rejected" ? request.reviewNote : null} />;
    }
  }

  return (
    <div className="mx-auto mt-16 max-w-md space-y-6 p-6">
      {body}
      <OtherCommunities />
      <div className="text-center">
        <Button variant="link" size="sm" onClick={signOut}>
          退出登录
        </Button>
      </div>
    </div>
  );
}

function Notice({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2 rounded-xl border p-6 text-center">
      <div className="mx-auto flex size-10 items-center justify-center rounded-full bg-muted">{icon}</div>
      <h1 className="text-title">{title}</h1>
      <div className="text-sm text-muted-foreground">{children}</div>
    </div>
  );
}

type Question = { id: string; kind: "text" | "choice" | "email"; prompt: string; options: string[]; required: boolean };
type SignupField = Parameters<typeof FieldInput>[0]["field"] & { value: FieldValue | null };

/** Join questions, then the profile fields the community asks on sign-up (saved to the profile). */
function ApplyForm({ questions, fields, rejectedNote }: { questions: Question[]; fields: SignupField[]; rejectedNote: string | null }) {
  const queryClient = useQueryClient();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [values, setValues] = useState<Record<string, FieldValue | null>>(() => Object.fromEntries(fields.map((f) => [f.id, f.value])));
  const apply = useMutation(orpc.join.apply.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    apply.mutate({
      answers: questions.map((q) => ({ questionId: q.id, answer: answers[q.id] ?? "" })),
      fields: fields.map((f) => ({ fieldId: f.id, value: values[f.id] ?? null })),
    });
  };
  return (
    <form className="space-y-4 rounded-xl border p-6" onSubmit={submit}>
      <div>
        <h1 className="text-title">申请加入社区</h1>
        <p className="mt-1 text-sm text-muted-foreground">这个社区需要管理员审批。{questions.length + fields.length > 0 && "请先回答几个问题。"}</p>
      </div>
      {rejectedNote && <p className="rounded-lg bg-muted p-3 text-sm">上次申请的管理员备注：{rejectedNote}</p>}
      {questions.map((q) => (
        <label key={q.id} className="block space-y-1.5 text-sm">
          <span className="font-medium">
            {q.prompt}
            {!q.required && <span className="font-normal text-muted-foreground">（选填）</span>}
          </span>
          {q.kind === "choice" ? (
            <select className={inputClass} required={q.required} value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}>
              <option value="">请选择</option>
              {q.options.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          ) : q.kind === "email" ? (
            <input className={inputClass} type="email" required={q.required} value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} />
          ) : (
            <textarea className={inputClass} rows={3} maxLength={2000} required={q.required} value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} />
          )}
        </label>
      ))}
      {fields.map((f) => (
        <FieldInput key={f.id} field={f} value={values[f.id] ?? null} onChange={(v) => setValues({ ...values, [f.id]: v })} />
      ))}
      {apply.error && <p className="text-sm text-destructive">{apply.error.message}</p>}
      <Button type="submit" className="w-full" disabled={apply.isPending}>
        提交申请
      </Button>
    </form>
  );
}
