import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, Lock } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { type Client, formatShortTime } from "@terminus/client";
import { Field } from "@/components/ui/field";
import { AgentStatsCards, ConnectionInfo } from "@/components/agents";
import { ImageUploadField } from "@/components/uploads";
import { ActorAvatar } from "@/components/actor";
import { AgentBadge, inputClass } from "@/components/members";
import { LoadMore } from "@/components/ui/load-more";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field-error";
import { client, orpc, isMissing } from "@/lib/api";
import { cn } from "@/lib/utils";
import { EmptyState, Skeleton, QueryState } from "@/components/ui/states";
import { selectedClass } from "@/components/ui/selected";
import { Badge } from "@/components/ui/badge";
import { askToConfirm } from "@/components/ui/confirm-dialog";

type Tab = "profile" | "rules" | "connect" | "log" | "stats";
const TABS: { tab: Tab; label: MessageDescriptor }[] = [
  { tab: "profile", label: msg`Profile` },
  { tab: "rules", label: msg`Permissions and rules` },
  { tab: "connect", label: msg`Connect` },
  { tab: "log", label: msg`Activity log` },
  { tab: "stats", label: msg`Stats` },
];

export const Route = createFileRoute("/_app/admin/agents/$agentId")({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab } => ({ tab: TABS.some((t) => t.tab === search.tab) ? (search.tab as Tab) : undefined }),
  component: AgentAdmin,
});

type Agent = Awaited<ReturnType<Client["agents"]["get"]>>;
const date = (d: Date | string) => formatShortTime(new Date(d));

/** Admin: one agent (design v0.4 "Profile (Agent)" in amber, and the admin's matrix, rules, keys and webhooks). */
function AgentAdmin() {
  const { t, i18n } = useLingui();
  const { agentId } = Route.useParams();
  const { tab = "profile" } = Route.useSearch();
  const agent = useQuery(orpc.agents.get.queryOptions({ input: { agentId } }));
  if (isMissing(agent.error))
    return (
      <p className="text-sm text-muted-foreground">
        <Trans>This Agent doesn't exist, or you're not an admin.</Trans>
      </p>
    );
  if (!agent.data) return <QueryState query={agent} skeleton={<Skeleton className="h-40 rounded-xl" />} />;
  const a = agent.data;
  const owner = a.owner?.displayName ?? t`Not set`;
  const today = a.usage.today;
  const quota = a.dailyQuota;
  return (
    <div className="space-y-6">
      <Link to="/admin/agents" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="size-4 shrink-0" /> <Trans>All Agents</Trans>
      </Link>
      {/* Agent profiles carry the amber accent (design v0.4 §5). */}
      <header className="flex flex-wrap items-center gap-4 rounded-xl border border-agent-border bg-agent-surface p-5">
        <ActorAvatar actor={{ ...a, kind: "agent" }} size={56} />
        <div className="min-w-0 flex-1">
          <h1 className="flex flex-wrap items-center gap-2 font-sans font-semibold text-title break-words text-agent">
            {a.displayName} <AgentBadge />
          </h1>
          <p className="text-sm text-muted-foreground">
            @{a.handle} · {a.isBuiltin ? t`Built-in` : t`Added by an admin`} · <Trans>Owner: {owner}</Trans> ·{" "}
            {quota ? <Trans>{today} actions today / quota {quota}</Trans> : <Plural value={today} one="# action today" other="# actions today" />}
          </p>
        </div>
        <Badge tone={a.status === "active" ? "success" : "neutral"}>
          {a.status === "active" ? t`Running` : t`Paused`}
        </Badge>
      </header>
      <nav className="flex gap-1 overflow-x-auto border-b pb-2">
        {TABS.map((item) => (
          <Link
            key={item.tab}
            to="/admin/agents/$agentId"
            params={{ agentId }}
            search={{ tab: item.tab === "profile" ? undefined : item.tab }}
            className={cn("shrink-0 rounded-md px-3 py-1.5 text-sm whitespace-nowrap", tab === item.tab ? selectedClass : "hover:bg-muted")}
          >
            {i18n._(item.label)}
          </Link>
        ))}
      </nav>
      {tab === "profile" && <ProfileTab agent={a} />}
      {tab === "rules" && <RulesTab agent={a} />}
      {tab === "connect" && <ConnectTab agent={a} />}
      {tab === "log" && <LogTab agentId={a.id} />}
      {tab === "stats" && <StatsTab agentId={a.id} />}
    </div>
  );
}

function useSave() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: orpc.agents.key() });
}

function ProfileTab({ agent: a }: { agent: Agent }) {
  const { t } = useLingui();
  const saved = useSave();
  const members = useQuery(orpc.members.list.queryOptions({ input: { limit: 100, state: "active" } }));
  const [form, setForm] = useState({
    displayName: a.displayName,
    avatarUrl: a.avatarUrl ?? "",
    headline: a.headline ?? "",
    bio: a.bio ?? "",
    ownerActorId: a.owner?.id ?? "",
    description: a.description ?? "",
    model: a.model ?? "",
    systemPrompt: a.systemPrompt ?? "",
    suggestedQuestions: a.suggestedQuestions.join("\n"),
    capabilities: a.capabilities.join(", "),
    isAssistant: a.isAssistant,
  });
  const update = useMutation(orpc.agents.update.mutationOptions({ onSuccess: saved }));
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    update.mutate({
      agentId: a.id,
      displayName: form.displayName,
      avatarUrl: form.avatarUrl.trim() || null,
      headline: form.headline || null,
      bio: form.bio || null,
      ownerActorId: form.ownerActorId || null,
      description: form.description || null,
      model: form.model || null,
      systemPrompt: form.systemPrompt || null,
      suggestedQuestions: form.suggestedQuestions.split("\n").map((q) => q.trim()).filter(Boolean),
      capabilities: form.capabilities.split(/[,，]/).map((c) => c.trim()).filter(Boolean),
      isAssistant: form.isAssistant,
    });
  };
  const people = members.data?.items.filter((m) => m.actor.kind === "human") ?? [];
  const field = "block space-y-1 text-sm";
  return (
    <form className="space-y-4" onSubmit={submit}>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={field}>
          <span className="font-medium">
            <Trans>Name</Trans>
          </span>
          <input className={inputClass} required value={form.displayName} onChange={set("displayName")} />
          <FieldError error={update.error} name="displayName" />
        </label>
        <div className={field}>
          <span className="font-medium">
            <Trans>Avatar</Trans>
          </span>
          <ImageUploadField value={form.avatarUrl} onChange={(avatarUrl) => setForm((f) => ({ ...f, avatarUrl }))} target={{ purpose: "avatar" }} shape="circle" hint={t`Square, up to 5 MB`} />
        </div>
        <label className={field}>
          <span className="font-medium">
            <Trans>Headline</Trans>
          </span>
          <input className={inputClass} value={form.headline} onChange={set("headline")} />
          <FieldError error={update.error} name="headline" />
        </label>
        <label className={field}>
          <span className="font-medium">
            <Trans>Owner</Trans>
          </span>
          <select className={inputClass} value={form.ownerActorId} onChange={set("ownerActorId")}>
            <option value="">{t`Not set (admins are notified on hand-off to a person)`}</option>
            {a.owner && !people.some((p) => p.actor.id === a.owner!.id) && <option value={a.owner.id}>{a.owner.displayName}</option>}
            {people.map((p) => {
              const name = p.actor.displayName;
              const role = p.role === "admin" ? t`Admin` : p.role === "moderator" ? t`Moderator` : t`Member`;
              return (
                <option key={p.actor.id} value={p.actor.id}>
                  {t`${name} (${role})`}
                </option>
              );
            })}
          </select>
        </label>
      </div>
      <label className={field}>
        <span className="font-medium">
          <Trans>Bio</Trans>
        </span>
        <span className="block text-meta text-muted-foreground">
          <Trans>Members see it in the Ask AI sidebar and on the profile page.</Trans>
        </span>
        <textarea className={inputClass} rows={3} value={form.bio} onChange={set("bio")} />
        <FieldError error={update.error} name="bio" />
      </label>
      <label className={field}>
        <span className="font-medium">
          <Trans>Purpose (visible to admins)</Trans>
        </span>
        <input className={inputClass} value={form.description} onChange={set("description")} />
      </label>
      <label className={field}>
        <span className="font-medium">
          <Trans>Suggested questions</Trans>
        </span>
        <span className="block text-meta text-muted-foreground">
          <Trans>One per line, up to 6, shown in the Ask AI sidebar.</Trans>
        </span>
        <textarea className={inputClass} rows={3} value={form.suggestedQuestions} onChange={set("suggestedQuestions")} />
        <FieldError error={update.error} name={["suggestedQuestions", ...[0, 1, 2, 3, 4, 5].map((i) => `suggestedQuestions.${i}`)]} />
      </label>
      <label className={field}>
        <span className="font-medium">
          <Trans>System prompt</Trans>
        </span>
        <textarea className={`${inputClass} font-mono text-meta`} rows={5} value={form.systemPrompt} onChange={set("systemPrompt")} />
        <FieldError error={update.error} name="systemPrompt" />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={field}>
          <span className="font-medium">
            <Trans>Model</Trans>
          </span>
          <input className={inputClass} value={form.model} onChange={set("model")} placeholder={t`Leave empty to use the community default`} />
        </label>
        <label className={field}>
          <span className="font-medium">
            <Trans>Capability tags</Trans>
          </span>
          <input className={inputClass} value={form.capabilities} onChange={set("capabilities")} placeholder={t`Q&A, onboarding, summaries`} />
        </label>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 shrink-0" checked={form.isAssistant} onChange={(e) => setForm((f) => ({ ...f, isAssistant: e.target.checked }))} />
        <Trans>Answers members' Ask AI questions (one per community)</Trans>
      </label>
      {update.error && <p className="text-sm text-destructive">{update.error.message}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={update.isPending}>
          <Trans>Save</Trans>
        </Button>
        <Button type="button" variant="outline" className="h-auto min-h-9 whitespace-normal" disabled={update.isPending} onClick={() => update.mutate({ agentId: a.id, status: a.status === "active" ? "deactivated" : "active" })}>
          {a.status === "active" ? t`Pause Agent (its API keys stop working)` : t`Resume`}
        </Button>
        {update.isSuccess && (
          <span className="self-center text-sm text-muted-foreground">
            <Trans>Saved</Trans>
          </span>
        )}
      </div>
    </form>
  );
}

const COLUMNS = [
  { key: "read", label: msg({ message: "Read", context: "agent permission" }) },
  { key: "comment", label: msg({ message: "Comment", context: "agent permission" }) },
  { key: "post", label: msg({ message: "Post", context: "agent permission" }) },
  { key: "chat", label: msg({ message: "Chat", context: "agent permission" }) },
  { key: "moderate", label: msg`Moderation suggestions` },
] as const;
type Column = (typeof COLUMNS)[number]["key"];
const APPROVALS = [
  { key: "posts.create", label: msg`Posting`, hint: msg`Posts go to review first and are published once approved` },
  { key: "comments.create", label: msg`Commenting`, hint: msg`Comments go to review first` },
  { key: "chat.dm", label: msg`Starting direct messages`, hint: msg`Messaging a member who hasn't contacted it first creates an approval card` },
] as const;
const SKIP_RULES = [
  { key: "off", label: msg`Don't skip` },
  { key: "any_human", label: msg`A member has already answered (other than the author)` },
  { key: "staff", label: msg`An admin or moderator has already answered` },
  { key: "accepted", label: msg`There's already an accepted answer` },
] as const;
const SUBSCRIPTIONS = [
  { key: "post.created", label: msg`New posts` },
  { key: "member.joined", label: msg`New members joining` },
] as const;

function RulesTab({ agent: a }: { agent: Agent }) {
  const { t, i18n } = useLingui();
  const saved = useSave();
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  const policy = useMutation(orpc.agents.updatePolicy.mutationOptions({ onSuccess: saved }));
  const [matrix, setMatrix] = useState(a.spacePermissions);
  const [quota, setQuota] = useState(a.dailyQuota ? String(a.dailyQuota) : "");
  useEffect(() => setMatrix(a.spacePermissions), [a.spacePermissions]);
  const cell = (spaceId: string | null, col: Column) => (matrix ? (spaceId ? (matrix.spaces[spaceId] ?? matrix.default) : matrix.default).includes(col) : true);
  const toggle = (spaceId: string | null, col: Column) => {
    if (!matrix) return;
    const current = spaceId ? (matrix.spaces[spaceId] ?? matrix.default) : matrix.default;
    const next = current.includes(col) ? current.filter((c) => c !== col) : [...current, col];
    setMatrix(spaceId ? { ...matrix, spaces: { ...matrix.spaces, [spaceId]: next } } : { ...matrix, default: next });
  };
  const rows = spaces.data?.spaces ?? [];
  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-body font-semibold">
              <Trans>Spaces × actions</Trans>
            </h2>
            <p className="text-sm text-muted-foreground">
              <Trans>Narrows the API key scopes further and takes effect right away. Spaces not in the table follow "Other spaces".</Trans>
            </p>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={!!matrix}
              onChange={(e) => setMatrix(e.target.checked ? { default: ["read"], spaces: {} } : null)}
            />
            <Trans>Limit by space</Trans>
          </label>
        </div>
        {matrix ? (
          <div className="overflow-x-auto rounded-xl border">
            <table className="w-full text-sm">
              <thead className="bg-sidebar text-meta text-muted-foreground">
                <tr>
                  <th className="px-4 py-2 text-left font-medium">
                    <Trans>Space</Trans>
                  </th>
                  {COLUMNS.map((c) => (
                    <th key={c.key} className="px-3 py-2 font-medium">
                      {i18n._(c.label)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y">
                {[{ id: null as string | null, name: t`Other spaces`, emoji: "" }, ...rows].map((space) => (
                  <tr key={space.id ?? "default"}>
                    <td className="min-w-32 px-4 py-2">
                      {space.emoji} {space.name}
                    </td>
                    {COLUMNS.map((c) => (
                      <td key={c.key} className="px-3 py-2 text-center">
                        <input type="checkbox" aria-label={`${space.name} ${i18n._(c.label)}`} checked={cell(space.id, c.key)} onChange={() => toggle(space.id, c.key)} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-xl border p-4 text-sm text-muted-foreground">
            <Trans>Not limited by space: only the API key scopes apply (along with each space's own visibility).</Trans>
          </p>
        )}
        <Button size="sm" disabled={policy.isPending} onClick={() => policy.mutate({ agentId: a.id, spacePermissions: matrix })}>
          <Trans>Save permissions</Trans>
        </Button>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">
          <Trans>Needs approval by a person</Trans>
        </h2>
        <div className="space-y-2 rounded-xl border p-4">
          {APPROVALS.map((r) => (
            <label key={r.key} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1 shrink-0"
                checked={a.approvalActions.includes(r.key)}
                disabled={policy.isPending}
                onChange={(e) =>
                  policy.mutate({ agentId: a.id, approvalActions: (e.target.checked ? [...a.approvalActions, r.key] : a.approvalActions.filter((x) => x !== r.key)) as (typeof r.key)[] })
                }
              />
              <span>
                {i18n._(r.label)}
                <span className="block text-meta text-muted-foreground">{i18n._(r.hint)}</span>
              </span>
            </label>
          ))}
          <p className="flex items-start gap-2 border-t pt-3 text-sm text-muted-foreground">
            <Lock className="mt-0.5 size-4 shrink-0" />{" "}
            <span className="min-w-0">
              <Trans>Deleting or hiding others' content · bans · join requests · role changes: always decided by a person. Agents can only make suggestions.</Trans>
            </span>
          </p>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">
          <Trans>Quota</Trans>
        </h2>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            policy.mutate({ agentId: a.id, dailyQuota: quota ? Number(quota) : null });
          }}
        >
          <span className="text-sm">
            <Trans>Max write actions per day</Trans>
          </span>
          <input aria-label={t`Max write actions per day`} className={`${inputClass} w-28`} type="number" min={1} max={100000} placeholder={t`No limit`} value={quota} onChange={(e) => setQuota(e.target.value)} />
          <span className="text-sm">
            <Trans>(days counted in UTC)</Trans>
          </span>
          <Button size="sm" type="submit" variant="outline" disabled={policy.isPending}>
            <Trans>Save</Trans>
          </Button>
        </form>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">
          <Trans>Don't comment when someone has already answered</Trans>
        </h2>
        <div className="space-y-2 rounded-xl border p-4">
          {SKIP_RULES.map((r) => (
            <label key={r.key} className="flex items-start gap-2 text-sm">
              <input type="radio" name="skip" className="mt-1 shrink-0" checked={a.skipIfAnswered === r.key} disabled={policy.isPending} onChange={() => policy.mutate({ agentId: a.id, skipIfAnswered: r.key })} />
              {i18n._(r.label)}
            </label>
          ))}
          <p className="text-meta text-muted-foreground">
            <Trans>Applies only to top-level comments on posts; replies within comments are not affected.</Trans>
          </p>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">
          <Trans>Event subscriptions</Trans>
        </h2>
        <p className="text-sm text-muted-foreground">
          <Trans>It is always woken up when @mentioned, when it gets a direct message, when its post or comment gets a reply, and when there's a new Ask AI message. Below are extra community events to subscribe to.</Trans>
        </p>
        <div className="flex flex-wrap gap-4 rounded-xl border p-4">
          {SUBSCRIPTIONS.map((sub) => (
            <label key={sub.key} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={a.subscribedEvents.includes(sub.key)}
                disabled={policy.isPending}
                onChange={(e) =>
                  policy.mutate({
                    agentId: a.id,
                    subscribedEvents: (e.target.checked ? [...a.subscribedEvents, sub.key] : a.subscribedEvents.filter((x) => x !== sub.key)) as (typeof sub.key)[],
                  })
                }
              />
              {i18n._(sub.label)}
            </label>
          ))}
        </div>
      </section>
      {policy.error && <p className="text-sm text-destructive">{policy.error.message}</p>}
    </div>
  );
}

const KEY_PRESETS: { label: MessageDescriptor; actions: string[] }[] = [
  { label: msg`Read-only`, actions: ["spaces.read", "posts.read", "comments.read", "search.read", "search.ask"] },
  { label: msg`Q&A`, actions: ["spaces.read", "posts.read", "search.read", "search.ask", "comments.create", "reactions.create", "chat.read", "chat.write"] },
  { label: msg`Moderation suggestions`, actions: ["spaces.read", "posts.read", "moderation.read", "moderation.suggest", "reports.read", "posts.suggest"] },
];
const WAKEUPS = [
  { key: "mention", label: msg`@mentioned` },
  { key: "dm", label: msg`Direct message received` },
  { key: "reply", label: msg`Replied to` },
  { key: "conversation.message", label: msg`Ask AI message` },
  { key: "post.created", label: msg`New posts` },
  { key: "member.joined", label: msg`New members` },
] as const;

function Secret({ secret, onDone }: { secret: string; onDone: () => void }) {
  return (
    <div className="space-y-2 rounded-xl border border-warning/30 bg-warning/10 p-3 text-sm">
      <p className="font-medium">
        <Trans>This is shown only once. Copy and save it now:</Trans>
      </p>
      <code className="block rounded-md bg-background px-2 py-1.5 font-mono text-meta break-all">{secret}</code>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => navigator.clipboard?.writeText(secret)}>
          <Trans>Copy</Trans>
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          <Trans>I've saved it</Trans>
        </Button>
      </div>
    </div>
  );
}

function ConnectTab({ agent: a }: { agent: Agent }) {
  const { t, i18n } = useLingui();
  const saved = useSave();
  const [name, setName] = useState("");
  const [actions, setActions] = useState(KEY_PRESETS[1]!.actions.join(", "));
  const [secret, setSecret] = useState<string | null>(null);
  const issue = useMutation(orpc.agents.issueKey.mutationOptions({ onSuccess: (k) => (setSecret(k.secret), setName(""), saved()) }));
  const revoke = useMutation(orpc.agents.revokeKey.mutationOptions({ onSuccess: saved }));
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(["mention", "dm"]);
  const [hookSecret, setHookSecret] = useState<string | null>(null);
  const addHook = useMutation(orpc.agents.createWebhook.mutationOptions({ onSuccess: (h) => (setHookSecret(h.secret), setUrl(""), saved()) }));
  const live = a.keys.filter((k) => !k.revokedAt).length;
  return (
    <div className="space-y-8">
      <ConnectionInfo connection={a.connection} />

      <section className="space-y-3">
        <h2 className="text-body font-semibold">API Key</h2>
        {secret && <Secret secret={secret} onDone={() => setSecret(null)} />}
        <div className="divide-y rounded-xl border">
          {a.keys.length === 0 && (
            <p className="p-4 text-sm text-muted-foreground">
              <Trans>No API keys yet.</Trans>
            </p>
          )}
          {a.keys.map((k) => {
            const keyName = k.name;
            const lastUsed = k.lastUsedAt ? date(k.lastUsedAt) : null;
            return (
            <div key={k.id} className={cn("flex flex-wrap items-center gap-3 p-4 text-sm", k.revokedAt && "opacity-60")}>
              <span className="font-medium">{k.name}</span>
              <code className="font-mono text-meta text-muted-foreground">{k.prefix}••••</code>
              <span className="min-w-0 flex-1 truncate font-mono text-meta text-muted-foreground" title={k.scopes.actions.join(" · ")}>
                {k.scopes.actions.join(" · ")}
                {k.scopes.spaceIds?.length ? (
                  <>
                    {" · "}
                    <Plural value={k.scopes.spaceIds.length} one="# space" other="# spaces" />
                  </>
                ) : null}
              </span>
              <span className="text-meta text-muted-foreground">{k.revokedAt ? t`Revoked` : lastUsed ? t`Last used ${lastUsed}` : t`Never used`}</span>
              {!k.revokedAt && (
                <Button size="sm" variant="ghost" className="text-destructive" disabled={revoke.isPending} onClick={async () => (await askToConfirm({ title: t`Revoke "${keyName}"?`, description: t`Connections using it stop working right away.`, action: t`Revoke key` })) && revoke.mutate({ agentId: a.id, keyId: k.id })}>
                  <Trans>Revoke</Trans>
                </Button>
              )}
            </div>
            );
          })}
        </div>
        <form
          className="space-y-2 rounded-xl border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            issue.mutate({ agentId: a.id, name, actions: actions.split(/[\s,，]+/).filter(Boolean) });
          }}
        >
          <div className="flex flex-wrap gap-2">
            <input aria-label={t`Key name`} className={`${inputClass} w-full sm:w-48`} placeholder={t`Name, for example: Production`} required value={name} onChange={(e) => setName(e.target.value)} />
            {KEY_PRESETS.map((p) => (
              <Button key={p.label.id} type="button" size="sm" variant="ghost" onClick={() => setActions(p.actions.join(", "))}>
                {i18n._(p.label)}
              </Button>
            ))}
          </div>
          <textarea className={`${inputClass} font-mono text-meta`} rows={2} value={actions} onChange={(e) => setActions(e.target.value)} aria-label={t`Scopes`} />
          {issue.error && <p className="text-sm text-destructive">{issue.error.message}</p>}
          <Button size="sm" type="submit" disabled={issue.isPending || !name.trim()}>
            <Trans>Issue API key</Trans>
          </Button>
          <p className="text-meta text-muted-foreground">
            <Plural value={live} one="# active key." other="# active keys." />{" "}
            <Trans>Admin actions (access groups, members, moderation) must be listed in the scopes explicitly; * doesn't cover them.</Trans>
          </p>
        </form>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">Webhook</h2>
        <p className="text-sm text-muted-foreground">
          <Trans>Wakes an external Agent: when an event happens, it POSTs a JSON body with only ids (no content), signed with HMAC-SHA256. Failures are retried after 2, 4, 8 and 16 seconds, 5 attempts in total.</Trans>
        </p>
        {hookSecret && <Secret secret={hookSecret} onDone={() => setHookSecret(null)} />}
        {a.webhooks.map((h) => (
          <WebhookRow key={h.id} agentId={a.id} hook={h} onSecret={setHookSecret} />
        ))}
        <form
          className="space-y-2 rounded-xl border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            addHook.mutate({ agentId: a.id, url, events: events as (typeof WAKEUPS)[number]["key"][] });
          }}
        >
          <Field label={t`Webhook URL`}>
            <input className={inputClass} type="url" placeholder="https://your-agent.example/hooks/terminus" required value={url} onChange={(e) => setUrl(e.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-3">
            {WAKEUPS.map((w) => (
              <label key={w.key} className="flex items-center gap-1.5 text-sm">
                <input type="checkbox" checked={events.includes(w.key)} onChange={(e) => setEvents((ev) => (e.target.checked ? [...ev, w.key] : ev.filter((x) => x !== w.key)))} />
                {i18n._(w.label)}
              </label>
            ))}
          </div>
          {addHook.error && <p className="text-sm text-destructive">{addHook.error.message}</p>}
          <Button size="sm" type="submit" disabled={addHook.isPending}>
            <Trans>Add webhook</Trans>
          </Button>
        </form>
      </section>
    </div>
  );
}

const DELIVERY = { pending: msg`Retrying`, succeeded: msg`Succeeded`, failed: msg`Failed` } as const;

function WebhookRow({ agentId, hook, onSecret }: { agentId: string; hook: Agent["webhooks"][number]; onSecret: (s: string) => void }) {
  const { t, i18n } = useLingui();
  const hint = hook.secretHint;
  const wakeup = (key: string) => {
    const label = WAKEUPS.find((w) => w.key === key)?.label;
    return label ? i18n._(label) : key;
  };
  const events = hook.events.length ? hook.events.map(wakeup).join(" · ") : t`All`;
  const saved = useSave();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const deliveries = useQuery({ ...orpc.agents.deliveries.queryOptions({ input: { agentId, webhookId: hook.id, limit: 20 } }), enabled: open });
  const update = useMutation(orpc.agents.updateWebhook.mutationOptions({ onSuccess: (h) => (h.secret && onSecret(h.secret), saved()) }));
  const remove = useMutation(orpc.agents.deleteWebhook.mutationOptions({ onSuccess: saved }));
  const ping = useMutation(orpc.agents.pingWebhook.mutationOptions({ onSuccess: () => (setOpen(true), queryClient.invalidateQueries({ queryKey: orpc.agents.deliveries.key() })) }));
  return (
    <div className="space-y-3 rounded-xl border p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 truncate font-mono text-meta">{hook.url}</code>
        <span className="text-meta text-muted-foreground">
          <Trans>Secret {hint}</Trans>
        </span>
        <label className="flex items-center gap-1.5 text-meta">
          <input type="checkbox" checked={hook.active} onChange={(e) => update.mutate({ agentId, webhookId: hook.id, active: e.target.checked })} /> <Trans>Enabled</Trans>
        </label>
      </div>
      <p className="text-meta text-muted-foreground">
        <Trans>Events: {events}</Trans>
      </p>
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="outline" disabled={ping.isPending} onClick={() => ping.mutate({ agentId, webhookId: hook.id })}>
          <Trans>Send test</Trans>
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen((v) => !v)}>
          {open ? t`Hide deliveries` : t`Deliveries`}
        </Button>
        <Button size="sm" variant="ghost" disabled={update.isPending} onClick={async () => (await askToConfirm({ title: t`Rotate the secret?`, description: t`The old secret stops working right away.`, action: t`Rotate secret` })) && update.mutate({ agentId, webhookId: hook.id, rotateSecret: true })}>
          <Trans>Rotate secret</Trans>
        </Button>
        <Button size="sm" variant="ghost" className="text-destructive" disabled={remove.isPending} onClick={async () => (await askToConfirm({ title: t`Delete this webhook?`, action: t`Delete webhook` })) && remove.mutate({ agentId, webhookId: hook.id })}>
          <Trans>Delete</Trans>
        </Button>
      </div>
      {open && (
        <div className="divide-y rounded-xl bg-muted/50">
          {deliveries.data?.items.length === 0 && (
            <p className="p-3 text-meta text-muted-foreground">
              <Trans>No deliveries yet.</Trans>
            </p>
          )}
          {deliveries.data?.items.map((d) => (
            <div key={d.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-meta">
              <span className="min-w-24 font-medium">{wakeup(d.eventType)}</span>
              <span className={cn(d.status === "succeeded" ? "text-success" : d.status === "failed" ? "text-destructive" : "text-muted-foreground")}>{i18n._(DELIVERY[d.status])}</span>
              <span className="text-muted-foreground">
                <Plural value={d.attempts} one="# attempt" other="# attempts" />
                {d.responseStatus ? ` · HTTP ${d.responseStatus}` : ""}
                {d.lastError && d.status !== "succeeded" ? ` · ${d.lastError}` : ""}
              </span>
              <span className="ml-auto text-muted-foreground">{date(d.lastAttemptAt ?? d.createdAt)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const ACTION_LABELS: Record<string, MessageDescriptor> = {
  "comments.create": msg`Posted a comment`,
  "comments.update": msg`Edited a comment`,
  "comments.delete": msg`Deleted a comment`,
  "posts.create": msg`Published a post`,
  "messages.create": msg`Sent a message`,
  "posts.suggest": msg`Suggested an edit`,
  "moderation.suggest": msg`Submitted a moderation suggestion`,
  "assistant.answer": msg`Answered in Ask AI`,
  "agents.dmRequested": msg`Asked to send a direct message`,
  "reactions.toggle": msg`Reacted`,
  "chat.dm_started": msg`Started a direct message`,
};

function LogTab({ agentId }: { agentId: string }) {
  const { t, i18n } = useLingui();
  const log = useInfiniteQuery({
    queryKey: ["agent-log", agentId],
    queryFn: ({ pageParam }) => client.agents.log({ agentId, cursor: pageParam, limit: 30 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = log.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        <Trans>From the audit log: what it did itself, and what members did through it.</Trans>
      </p>
      <div className="divide-y rounded-xl border">
        {items.length === 0 && !log.isPending && <EmptyState compact title={t`No activity yet`} noAction="The log fills as the agent works" />}
        {items.map((e) => {
          const label = ACTION_LABELS[e.action];
          const requester = e.actor?.displayName;
          return (
          <div key={e.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
            <span className="font-medium">{label ? i18n._(label) : e.action}</span>
            {e.onBehalf && requester && (
              <span className="text-meta text-muted-foreground">
                <Trans>At {requester}'s request</Trans>
              </span>
            )}
            <code className="font-mono text-meta text-muted-foreground">
              {e.subjectType} {e.subjectId.slice(-8)}
            </code>
            <span className="ml-auto text-meta text-muted-foreground">{date(e.createdAt)}</span>
          </div>
          );
        })}
      </div>
      <LoadMore query={log} />
    </div>
  );
}

function StatsTab({ agentId }: { agentId: string }) {
  const { t } = useLingui();
  const [days, setDays] = useState(30);
  const stats = useQuery(orpc.agents.analytics.queryOptions({ input: { days, agentId } }));
  const row = stats.data?.items[0];
  const max = Math.max(1, ...(stats.data?.daily.map((d) => d.answers) ?? []));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1" role="group" aria-label={t`Time range`}>
        {[7, 30, 90].map((d) => (
          <Button key={d} size="sm" variant={days === d ? "selected" : "ghost"} onClick={() => setDays(d)}>
            <Trans>Last {d} days</Trans>
          </Button>
        ))}
      </div>
      {row && stats.data && <AgentStatsCards stats={row} minutesPerAnswer={stats.data.minutesPerAnswer} />}
      {stats.data && stats.data.daily.length > 0 && (
        <div className="rounded-xl border p-4">
          <p className="mb-3 text-meta text-muted-foreground">
            <Trans>Answers per day</Trans>
          </p>
          <div className="flex h-28 items-end gap-1">
            {stats.data.daily.map((d) => {
              const day = d.day;
              const answers = d.answers;
              return <div key={d.day} className="flex-1 rounded-t-sm bg-primary/70" style={{ height: `${(d.answers / max) * 100}%` }} title={t`${day}: ${answers}`} />;
            })}
          </div>
        </div>
      )}
    </div>
  );
}
