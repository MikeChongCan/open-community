import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { Clock, Lock } from "lucide-react";
import { useState, type FormEvent } from "react";
import { OtherCommunities } from "@/components/community-switcher";
import { FieldInput, type FieldValue } from "@/components/members";
import { Button } from "@/components/ui/button";
import { authClient, errorCode, orpc } from "@/lib/api";
import { inputClass } from "@/components/ui/input";
import { Skeleton, QueryState } from "@/components/ui/states";
import { formatDate } from "@terminus/client";
import { signOut } from "@/lib/sign-out";

export const Route = createFileRoute("/pending")({
  beforeLoad: async () => {
    const { data } = await authClient.getSession();
    if (!data) throw redirect({ to: "/login" });
  },
  component: Pending,
});

/** Where people wait before they are members: join questions, "Waiting for approval", a rejection, or a ban. */
function Pending() {
  const { t } = useLingui();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const status = useQuery({ ...orpc.join.status.queryOptions(), retry: false, refetchInterval: 60_000 });
  const leave = async () => {
    if (!(await signOut())) return;
    queryClient.clear();
    navigate({ to: "/login" });
  };

  let body: React.ReactNode = <QueryState query={status} skeleton={<Skeleton className="h-32 rounded-xl" />} />;
  if (errorCode(status.error) === "BANNED") {
    body = (
      <Notice icon={<Lock className="size-5" />} title={t`You can no longer access this community`}>
        <Trans>An admin removed you from the community, and you can't apply again. Contact a community admin if you have questions.</Trans>
      </Notice>
    );
  } else if (status.data) {
    const { policy, memberStatus, questions, request } = status.data;
    const canReapply = request?.status === "rejected" && request.reapplyAfter !== null && request.reapplyAfter <= new Date();
    if (memberStatus === "active") {
      body = (
        <Notice icon={<Clock className="size-5" />} title={t`You are already a member`}>
          <Button size="sm" className="mt-3" onClick={() => (queryClient.clear(), navigate({ to: "/" }))}>
            <Trans>Go to community</Trans>
          </Button>
        </Notice>
      );
    } else if (request?.status === "pending") {
      const submitted = formatDate(request.createdAt);
      body = (
        <Notice icon={<Clock className="size-5" />} title={t`Waiting for approval`}>
          <Trans>You sent your join request on {submitted}. We will let you know once an admin reviews it.</Trans>
          {request.answers.length > 0 && (
            <dl className="mt-4 space-y-2 text-left">
              {request.answers.map((a) => (
                <div key={a.questionId}>
                  <dt className="text-meta text-muted-foreground">{a.prompt}</dt>
                  <dd className="text-sm text-foreground">{a.answer}</dd>
                </div>
              ))}
            </dl>
          )}
        </Notice>
      );
    } else if (request?.status === "rejected" && !canReapply) {
      const note = request.reviewNote;
      const reapplyDate = request.reapplyAfter ? formatDate(request.reapplyAfter) : null;
      body = (
        <Notice icon={<Lock className="size-5" />} title={t`Request not approved`}>
          {note && (
            <p className="mb-2 rounded-lg bg-muted p-3 text-left text-foreground">
              <Trans>Note from the admin: {note}</Trans>
            </p>
          )}
          {reapplyDate ? <Trans>You can apply again after {reapplyDate}.</Trans> : <Trans>This community no longer accepts requests from you.</Trans>}
        </Notice>
      );
    } else if (policy === "invite") {
      body = (
        <Notice icon={<Lock className="size-5" />} title={t`Invite only`}>
          <Trans>This community only accepts invited members. Ask an admin for an invite link and open it to join.</Trans>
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
        <Button variant="link" size="sm" onClick={leave}>
          <Trans>Sign out</Trans>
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
  const { t } = useLingui();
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
        <h1 className="text-title">
          <Trans>Request to join the community</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {questions.length + fields.length > 0 ? (
            <Trans>This community needs admin approval. Please answer a few questions first.</Trans>
          ) : (
            <Trans>This community needs admin approval.</Trans>
          )}
        </p>
      </div>
      {rejectedNote && (
        <p className="rounded-lg bg-muted p-3 text-sm">
          <Trans>Note from the admin on your last request: {rejectedNote}</Trans>
        </p>
      )}
      {questions.map((q) => (
        <label key={q.id} className="block space-y-1.5 text-sm">
          <span className="font-medium">
            {q.prompt}
            {!q.required && (
              <span className="font-normal text-muted-foreground">
                {" "}
                <Trans>(optional)</Trans>
              </span>
            )}
          </span>
          {q.kind === "choice" ? (
            <select className={inputClass} required={q.required} value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}>
              <option value="">{t`Choose one`}</option>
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
        <Trans>Submit request</Trans>
      </Button>
    </form>
  );
}
