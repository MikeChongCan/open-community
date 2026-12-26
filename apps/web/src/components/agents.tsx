import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { plural, t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatNumber, intlTag, type Client, formatShortTime } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { inputClass } from "@/components/members";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { QueryState, EmptyState, SkeletonList } from "@/components/ui/states";
import { Send } from "lucide-react";

type Stats = Awaited<ReturnType<Client["agents"]["analytics"]>>["totals"];
type Connection = Awaited<ReturnType<Client["agents"]["list"]>>["connection"];

const percent = (r: number | null) => (r == null ? "—" : formatNumber(r, { style: "percent", maximumFractionDigits: 0 }));
function duration(minutes: number) {
  if (minutes < 60) return t`${minutes} min`;
  const hours = formatNumber(minutes / 60, { maximumFractionDigits: minutes < 600 ? 1 : 0 });
  return t`${hours} hr`;
}

/** The agent dashboard's numbers: answers, helpful and hand-off rates, time saved. */
export function AgentStatsCards({ stats, minutesPerAnswer }: { stats: Stats; minutesPerAnswer: number }) {
  const { t } = useLingui();
  const { conversationAnswers, commentAnswers, handoffs, conversations, actions } = stats;
  const tiles = [
    { label: t`Answers`, value: formatNumber(stats.answers), hint: t`Chats ${conversationAnswers} · Comments ${commentAnswers}` },
    { label: t`Helpful rate`, value: percent(stats.helpfulRate), hint: `👍 ${stats.helpful} · 👎 ${stats.unhelpful}` },
    { label: t`Handoff rate`, value: percent(stats.handoffRate), hint: t`${handoffs} / ${conversations} chats` },
    { label: t`Time saved (est.)`, value: duration(stats.minutesSaved), hint: plural(actions, { one: "# write action", other: "# write actions" }) },
  ];
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] gap-3 lg:grid-cols-4">
        {tiles.map((tile) => (
          <div key={tile.label} className="min-w-0 rounded-xl border p-4">
            <p className="text-meta text-muted-foreground">{tile.label}</p>
            <p className="mt-1 font-sans font-semibold text-title break-words tabular-nums">{tile.value}</p>
            <p className="mt-0.5 text-meta break-words text-muted-foreground">{tile.hint}</p>
          </div>
        ))}
      </div>
      <p className="text-meta text-muted-foreground">
        <Trans>
          Time saved (est.) = (chat answers not marked "Not helpful" and not handed off + Agent answers under posts) × {minutesPerAnswer} min.
        </Trans>
      </p>
    </div>
  );
}

/** Approval cards (amber, design v0.4 §5 rule 5): agent DMs that wait for a person. Send as written or edited, or not at all. */
export function AgentApprovalCards() {
  const { t } = useLingui();
  const cards = useQuery(orpc.agents.dmRequests.queryOptions({ input: { status: "pending", limit: 20 } }));
  if (!cards.data) return <QueryState query={cards} skeleton={<SkeletonList count={1} />} />;
  if (cards.data.items.length === 0) return <EmptyState icon={Send} title={t`No messages waiting for approval`} noAction="Cards arrive when an agent asks" />;
  return (
    <div className="space-y-3">
      {cards.data?.items.map((card) => (
        <ApprovalCard key={card.id} card={card} />
      ))}
    </div>
  );
}

function ApprovalCard({ card }: { card: Awaited<ReturnType<Client["agents"]["dmRequests"]>>["items"][number] }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [text, setText] = useState(card.text);
  const decide = useMutation(orpc.agents.decideDmRequest.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.agents.key() }) }));
  const listed = new Intl.ListFormat(intlTag(), { style: "short", type: "conjunction" }).format(card.recipients.map((r) => r.displayName));
  const count = card.recipientCount;
  const names = count > card.recipients.length ? plural(count, { one: `${listed} (# person in total)`, other: `${listed} (# people in total)` }) : listed;
  const agentName = card.agent.displayName;
  const token = "{name}";
  return (
    <div className="space-y-3 rounded-xl border border-agent-border bg-agent-surface p-4">
      <div className="flex items-center gap-2.5">
        <ActorAvatar actor={card.agent} size={32} />
        <p className="min-w-0 flex-1 text-sm">
          <Trans>
            <span className="font-medium text-agent">{agentName}</span> wants to send a message to <span className="font-medium">{names}</span>
          </Trans>
          {card.reason && <span className="block text-meta text-muted-foreground">{card.reason}</span>}
        </p>
        <span className="shrink-0 text-meta text-muted-foreground">{formatShortTime(new Date(card.createdAt))}</span>
      </div>
      <textarea className={`${inputClass} bg-background`} rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-label={t`Message text`} />
      <p className="text-meta text-muted-foreground">
        <Trans>{token} is replaced with each member's name. Members who don't accept Agent messages are skipped.</Trans>
      </p>
      {decide.error && <p className="text-sm text-destructive">{decide.error.message}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={decide.isPending || !text.trim()} onClick={() => decide.mutate({ requestId: card.id, decision: "send", text })}>
          <Trans>Send</Trans>
        </Button>
        <Button size="sm" variant="ghost" disabled={decide.isPending} onClick={() => decide.mutate({ requestId: card.id, decision: "dismiss" })}>
          <Trans>Don't send</Trans>
        </Button>
      </div>
    </div>
  );
}

/** How an admin connects an external agent: the MCP endpoint, the key header, wake-ups and their signature. */
export function ConnectionInfo({ connection }: { connection: Connection }) {
  const { t } = useLingui();
  const origin = window.location.origin;
  const rows = [
    [t`MCP endpoint`, `${origin}${connection.mcpPath}`],
    [t`Transport`, connection.transport],
    [t`Authentication`, connection.auth],
    [t`Tool naming`, connection.toolNaming],
    [t`Event stream (SSE)`, `${origin}${connection.eventsPath}`],
    [t`Webhook signature`, connection.signatureHeader],
  ];
  return (
    <section className="space-y-3 rounded-xl border p-5">
      <h2 className="text-body font-semibold">
        <Trans>Connect an external Agent (MCP)</Trans>
      </h2>
      <p className="text-sm text-muted-foreground">
        <Trans>
          MCP is open only to admins, moderators and Agents. Issue the Agent an API key, then connect with the addresses below. When it's @mentioned, gets a
          message or a new post comes in, you can wake it through the event stream or a webhook.
        </Trans>
      </p>
      <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[minmax(8rem,auto)_1fr]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="font-mono text-meta break-all">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
