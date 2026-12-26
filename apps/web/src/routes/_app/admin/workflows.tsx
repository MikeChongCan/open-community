import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { MessageDescriptor } from "@lingui/core";
import { msg, t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { intlTag, type Client, formatShortTime } from "@terminus/client";
import { Field } from "@/components/ui/field";
import { ActorAvatar } from "@/components/actor";
import { inputClass } from "@/components/members";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { EmptyState, QueryState } from "@/components/ui/states";
import { askToConfirm } from "@/components/ui/confirm-dialog";

export const Route = createFileRoute("/_app/admin/workflows")({ component: WorkflowsAdmin });

type Workflow = Awaited<ReturnType<Client["workflows"]["list"]>>["items"][number];
type TriggerKind = Workflow["trigger"]["kind"];
type ActionKind = Workflow["action"]["kind"];

const TRIGGERS: Record<TriggerKind, MessageDescriptor> = {
  member_joined: msg`A new member joins`,
  post_created: msg`A new post in a space`,
  keyword: msg`A keyword matches`,
  event_ended: msg`An event ends`,
};
const ACTIONS: Record<ActionKind, { label: MessageDescriptor; hint: MessageDescriptor }> = {
  agent_comment: { label: msg`Agent comment`, hint: msg`Answers under the post; skipped by the Agent's rules when someone already answered` },
  ai_flag: { label: msg`AI report`, hint: msg`Sent to the moderation inbox for a person to decide` },
  ai_retitle: { label: msg`AI retitle`, hint: msg`Suggests a title for a moderator to accept` },
  ai_topic: { label: msg`AI topic`, hint: msg`Picks from the space's topics for a moderator to accept` },
  agent_dm: { label: msg`Agent direct message`, hint: msg`Creates an approval card for several recipients or when approval is needed; members who refuse Agent messages are skipped` },
};
const RUN_STATUS = { done: msg`Done`, suggested: msg`Awaiting a decision`, skipped: msg`Skipped`, failed: msg`Failed` } as const;
const date = (d: Date | string) => formatShortTime(new Date(d));
const list = (items: string[]) => new Intl.ListFormat(intlTag(), { type: "unit", style: "short" }).format(items);
/** Template variables the server fills in (code identifiers, not copy). */
const NAME_VAR = "{name}";
const COMMUNITY_VAR = "{community}";

/** Admin: workflows (a trigger and one agent action) and their run log. */
function WorkflowsAdmin() {
  const { t } = useLingui();
  const list = useQuery({ ...orpc.workflows.list.queryOptions(), retry: false });
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  if (list.isError) return <p className="text-sm text-muted-foreground"><Trans>Only admins can manage workflows.</Trans></p>;
  const spaceName = (id?: string | null) => (id ? (spaces.data?.spaces.find((s) => s.id === id)?.name ?? t`A space`) : t`All spaces`);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-sans font-semibold text-title">
          <Trans>Workflows</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>One trigger + one Agent action. Actions that change content only create suggestions or approval cards; without a configured language model, templates and keyword matching are used.</Trans>
        </p>
      </div>
      <div className="space-y-3">
        {!list.data && <QueryState query={list} />}
        {list.data?.items.length === 0 && <EmptyState compact title={t`No workflows yet`} noAction="The create form is on this page" />}
        {list.data?.items.map((w) => (
          <WorkflowRow key={w.id} workflow={w} where={"spaceId" in w.trigger ? spaceName(w.trigger.spaceId) : null} />
        ))}
      </div>
      {list.data && <NewWorkflow actions={list.data.actions as Record<TriggerKind, ActionKind[]>} />}
    </div>
  );
}

function WorkflowRow({ workflow: w, where }: { workflow: Workflow; where: string | null }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: orpc.workflows.key() });
  const update = useMutation(orpc.workflows.update.mutationOptions({ onSuccess: invalidate }));
  const remove = useMutation(orpc.workflows.delete.mutationOptions({ onSuccess: invalidate }));
  const [open, setOpen] = useState(false);
  const runs = useQuery({ ...orpc.workflows.runs.queryOptions({ input: { workflowId: w.id, limit: 20 } }), enabled: open });
  const total = Object.values(w.runs).reduce((a, b) => a + (b ?? 0), 0);
  return (
    <div className="space-y-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center gap-3">
        <ActorAvatar actor={w.agent} size={32} />
        <div className="min-w-0 flex-1">
          <p className="font-medium break-words">{w.name}</p>
          <p className="text-meta text-muted-foreground">
            <WorkflowSummary
              trigger={t(TRIGGERS[w.trigger.kind])}
              where={where}
              keywords={w.trigger.kind === "keyword" ? list(w.trigger.keywords) : null}
              agent={w.agent.displayName}
              action={t(ACTIONS[w.action.kind].label)}
            />
          </p>
        </div>
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={w.enabled} disabled={update.isPending} onChange={(e) => update.mutate({ workflowId: w.id, enabled: e.target.checked })} /> <Trans>Enabled</Trans>
        </label>
        <Button size="sm" variant="ghost" onClick={() => setOpen((v) => !v)}>
          <Trans>Run log {total}</Trans>
        </Button>
        <Button size="icon" variant="ghost" className="text-destructive" aria-label={t`Delete`}
          onClick={async () => {
            const name = w.name;
            if (await askToConfirm({ title: t`Delete the workflow "${name}"?`, action: t`Delete workflow` })) remove.mutate({ workflowId: w.id });
          }}
        >
          <Trash2 />
        </Button>
      </div>
      {open && (
        <div className="divide-y rounded-xl bg-muted/50">
          {runs.data?.items.length === 0 && <p className="p-3 text-meta text-muted-foreground"><Trans>Hasn't run yet.</Trans></p>}
          {runs.data?.items.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-meta">
              <span className={cn("min-w-16 shrink-0 font-medium", r.status === "failed" && "text-destructive", r.status === "done" && "text-success")}>{t(RUN_STATUS[r.status])}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {r.detail}
                {r.generated ? <> · <Trans>AI-generated</Trans></> : null}
              </span>
              <span className="text-muted-foreground">{date(r.createdAt)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function NewWorkflow({ actions }: { actions: Record<TriggerKind, ActionKind[]> }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const agents = useQuery(orpc.agents.list.queryOptions());
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  const [name, setName] = useState("");
  const [agentId, setAgentId] = useState("");
  const [trigger, setTrigger] = useState<TriggerKind>("post_created");
  const [spaceId, setSpaceId] = useState("");
  const [keywords, setKeywords] = useState("");
  const [action, setAction] = useState<ActionKind>("agent_comment");
  const [text, setText] = useState("");
  const create = useMutation(
    orpc.workflows.create.mutationOptions({
      onSuccess: () => {
        setName("");
        setText("");
        setKeywords("");
        return queryClient.invalidateQueries({ queryKey: orpc.workflows.key() });
      },
    }),
  );
  const allowed = actions[trigger] ?? [];
  const chosen = allowed.includes(action) ? action : allowed[0]!;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const space = spaceId || null;
    const triggerInput =
      trigger === "member_joined"
        ? { kind: trigger }
        : trigger === "keyword"
          ? { kind: trigger, keywords: keywords.split(/[,，、\s]+/).filter(Boolean), spaceId: space }
          : { kind: trigger, spaceId: space };
    const a =
      chosen === "agent_dm" ? { kind: chosen, text } : chosen === "agent_comment" ? { kind: chosen, text: text || null } : chosen === "ai_flag" ? { kind: chosen } : { kind: chosen };
    create.mutate({ name, agentId: agentId || agents.data!.items[0]!.id, trigger: triggerInput, action: a } as Parameters<typeof create.mutate>[0]);
  };
  return (
    <form className="space-y-3 rounded-xl border p-4 sm:p-5" onSubmit={submit}>
      <h2 className="text-body font-semibold">
        <Trans>New workflow</Trans>
      </h2>
      <Field label={t`Name`}>
        <input className={inputClass} placeholder={t`Name, e.g. Auto-answer new posts`} required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="font-medium">
            <Trans>When</Trans>
          </span>
          <select className={inputClass} value={trigger} onChange={(e) => setTrigger(e.target.value as TriggerKind)}>
            {(Object.keys(TRIGGERS) as TriggerKind[]).map((k) => (
              <option key={k} value={k}>
                {t(TRIGGERS[k])}
              </option>
            ))}
          </select>
        </label>
        {trigger !== "member_joined" && (
          <label className="space-y-1 text-sm">
            <span className="font-medium">
              <Trans>Space</Trans>
            </span>
            <select className={inputClass} value={spaceId} onChange={(e) => setSpaceId(e.target.value)}>
              <option value="">{t`All spaces`}</option>
              {spaces.data?.spaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {trigger === "keyword" && (
        <Field label={t`Keywords, separated by commas or spaces (matches posts and comments)`}>
          <input className={inputClass} required value={keywords} onChange={(e) => setKeywords(e.target.value)} />
        </Field>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="font-medium">
            <Trans context="workflow agent">By</Trans>
          </span>
          <select className={inputClass} value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            {agents.data?.items.map((a) => (
              <option key={a.id} value={a.id}>
                {a.displayName}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">
            <Trans context="workflow action">Do</Trans>
          </span>
          <select className={inputClass} value={chosen} onChange={(e) => setAction(e.target.value as ActionKind)}>
            {allowed.map((k) => (
              <option key={k} value={k}>
                {t(ACTIONS[k].label)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="text-meta text-muted-foreground">{t(ACTIONS[chosen].hint)}</p>
      {(chosen === "agent_comment" || chosen === "agent_dm") && (
        <Field label={chosen === "agent_dm" ? t`Message` : t`Reply template (optional)`}>
          <textarea
            className={inputClass}
            rows={3}
            required={chosen === "agent_dm"}
            placeholder={dmPlaceholder(chosen === "agent_dm")}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
      )}
      {create.error && <p className="text-sm text-destructive">{create.error.message}</p>}
      <Button type="submit" disabled={create.isPending || !agents.data?.items.length}>
        <Trans>Create</Trans>
      </Button>
    </form>
  );
}

function dmPlaceholder(dm: boolean) {
  const name = NAME_VAR;
  const community = COMMUNITY_VAR;
  return dm ? t`${name}, welcome to ${community}!` : t`Leave empty to answer from the community content the Agent can see, or write a template, e.g. "Welcome ${name}!"`;
}

function WorkflowSummary({ trigger, where, keywords, agent, action }: { trigger: string; where: string | null; keywords: string | null; agent: string; action: string }) {
  if (keywords !== null)
    return (
      <Trans>
        {trigger} ({where}): {keywords} → {agent}: {action}
      </Trans>
    );
  if (where !== null)
    return (
      <Trans>
        {trigger} ({where}) → {agent}: {action}
      </Trans>
    );
  return (
    <Trans>
      {trigger} → {agent}: {action}
    </Trans>
  );
}
