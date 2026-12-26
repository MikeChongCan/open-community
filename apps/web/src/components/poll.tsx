import { t } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart3, Download, Plus, Timer, Users, X } from "lucide-react";
import { useEffect, useState } from "react";
import { ActorAvatar } from "@/components/actor";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { client, orpc } from "@/lib/api";
import { emptyPoll, pollInput, type PollDraft } from "@/lib/poll-draft";
import { formatTime, toLocalInput, type Post } from "@/lib/posts";
import { postsChanged } from "@/lib/refresh";
import { useVote } from "@/lib/toggles";
import { cn } from "@/lib/utils";
import { toast } from "@/components/ui/toast";

type Poll = NonNullable<Post["poll"]>;

const field = "w-full rounded-lg border border-input bg-transparent px-3 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

/** Composer part (design v0.4 composer board): question, 2–5 options, optional deadline, results switch. */
export function PollEditor({ value, onChange, onRemove, locked = false }: { value: PollDraft; onChange: (d: PollDraft) => void; onRemove?: () => void; locked?: boolean }) {
  const set = (patch: Partial<PollDraft>) => onChange({ ...value, ...patch });
  const { t } = useLingui();
  return (
    <div className="space-y-2 rounded-xl border bg-sidebar p-3">
      <div className="flex items-center gap-2">
        <BarChart3 className="size-4 shrink-0 text-muted-foreground" />
        <input aria-label={t`Poll question`} className={cn(field, "font-medium")} placeholder={t`Poll question, e.g. How often do you hold events?`} maxLength={300} value={value.question} onChange={(e) => set({ question: e.target.value })} />
        {onRemove && (
          <Button size="icon" variant="ghost" aria-label={t`Remove poll`} onClick={onRemove}>
            <X />
          </Button>
        )}
      </div>
      {value.options.map((o, i) => {
        const n = i + 1;
        return (
        <div key={i} className="flex items-center gap-2 pl-6">
          <input aria-label={t`Option ${n}`}
            className={field}
            placeholder={t`Option ${n}`}
            maxLength={100}
            value={o}
            disabled={locked}
            onChange={(e) => set({ options: value.options.map((x, j) => (j === i ? e.target.value : x)) })}
          />
          {!locked && value.options.length > 2 && (
            <Button size="icon" variant="ghost" aria-label={t`Delete option ${n}`} onClick={() => set({ options: value.options.filter((_, j) => j !== i) })}>
              <X />
            </Button>
          )}
        </div>
        );
      })}
      {locked && <p className="pl-6 text-meta text-muted-foreground">
          <Trans>People have already voted, so the options can't be changed.</Trans>
        </p>}
      <div className="flex flex-wrap items-center gap-3 pl-6 text-sm">
        {!locked && value.options.length < 5 && (
          <Button size="sm" variant="ghost" onClick={() => set({ options: [...value.options, ""] })}>
            <Plus /> <Trans>Add option</Trans>
          </Button>
        )}
        <label className="flex max-w-full min-w-0 flex-wrap items-center gap-1.5 text-muted-foreground">
          <Timer className="size-4 shrink-0" /> <Trans>Deadline</Trans>
          <input type="datetime-local" className="max-w-full min-w-0 rounded-lg border border-input bg-transparent px-2 py-1 text-sm" min={toLocalInput(new Date())} value={value.closesAt} onChange={(e) => set({ closesAt: e.target.value })} />
        </label>
        <label className="flex items-center gap-1.5 text-muted-foreground">
          <input type="checkbox" checked={value.membersSeeResults} onChange={(e) => set({ membersSeeResults: e.target.checked })} /> <Trans>Members can see results</Trans>
        </label>
      </div>
    </div>
  );
}

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  // The state only re-renders each second; read the clock itself so the first frame after voting is not stale
  // (it showed "Undo vote (17s)" for a 15-second window).
  return active ? Date.now() : now;
}

function countdown(ms: number) {
  const m = Math.floor(ms / 60_000);
  if (m >= 60 * 24) {
    const days = Math.floor(m / 1440);
    const hours = Math.floor((m % 1440) / 60);
    return t`Closes in ${days}d ${hours}h`;
  }
  if (m >= 60) {
    const hours = Math.floor(m / 60);
    const minutes = m % 60;
    return t`Closes in ${hours}h ${minutes}m`;
  }
  const seconds = Math.floor((ms % 60_000) / 1000);
  return t`Closes in ${m}m ${seconds}s`;
}

/** The poll card inside a post: vote (people), results when allowed, 15-second undo, voters and CSV for the creator and staff. */
export function PollCard({ post }: { post: Post }) {
  const poll = post.poll!;
  const me = useQuery(orpc.me.get.queryOptions());
  const [voters, setVoters] = useState(false);
  const vote = useVote(post.id);
  const mineId = poll.myVote?.optionId ?? null;
  const closesAt = poll.closesAt ? new Date(poll.closesAt).getTime() : null;
  const undoUntil = poll.myVote?.undoUntil ? new Date(poll.myVote.undoUntil).getTime() : null;
  const now = useNow((!!closesAt && !poll.closed) || !!undoUntil);
  const closed = poll.closed || (closesAt !== null && closesAt <= now);
  const canUndo = undoUntil !== null && undoUntil > now && !closed;
  const canVote = !poll.myVote && !closed && post.status === "published" && me.data?.kind === "human";
  const showResults = poll.canSeeResults && (!!poll.myVote || closed || !canVote);
  const left = closesAt ? countdown(closesAt - now) : "";
  const closesOn = closesAt ? formatTime(new Date(closesAt)) : "";
  const seconds = undoUntil ? Math.ceil((undoUntil - now) / 1000) : 0;

  const exportCsv = async () => {
    const { filename, csv } = await client.polls.export({ postId: post.id });
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: filename });
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mt-4 space-y-2 rounded-xl border p-4">
      <p className="font-medium">{poll.question}</p>
      <ul className="space-y-1.5">
        {poll.options.map((o) => {
          const mine = poll.myVote?.optionId === o.id;
          const pct = showResults && poll.totalVotes ? Math.round(((o.votes ?? 0) / poll.totalVotes) * 100) : 0;
          return (
            <li key={o.id}>
              <button
                type="button"
                disabled={!canVote}
                onClick={() => void vote(mineId, o.id)}
                className={cn(
                  "relative flex h-10 w-full items-center overflow-hidden rounded-lg border px-3 text-left text-sm",
                  canVote ? "hover:border-primary/50 hover:bg-muted" : "cursor-default",
                  mine && "border-primary/50",
                )}
              >
                {showResults && <span className={cn("absolute inset-y-0 left-0", mine ? "bg-accent" : "bg-muted")} style={{ width: `${pct}%` }} aria-hidden />}
                <span className="relative min-w-0 flex-1 truncate">
                  {o.label}
                  {mine && (
                    <span className="ml-2 text-meta text-accent-foreground">
                      <Trans>My choice</Trans>
                    </span>
                  )}
                </span>
                {showResults && <span className={cn("relative shrink-0 text-meta tabular-nums", mine ? "text-foreground" : "text-muted-foreground")}>{pct}% · {o.votes}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
        {poll.totalVotes !== null && (
          <span>
            <Plural value={poll.totalVotes} one="# vote" other="# votes" />
          </span>
        )}
        {!poll.canSeeResults && (
          <span>
            <Trans>Only the creator and admins can see the results</Trans>
          </span>
        )}
        {closed ? (
          <span>
            <Trans>Voting has closed</Trans>
          </span>
        ) : closesAt ? (
          <span>
            <Trans>
              {left} ({closesOn})
            </Trans>
          </span>
        ) : null}
        {canUndo && (
          <button type="button" className="font-medium text-foreground underline" onClick={() => void vote(mineId, null)}>
            <Trans>Undo vote ({seconds}s)</Trans>
          </button>
        )}
        {poll.canSeeVoters && (
          <>
            <button type="button" className="ml-auto inline-flex items-center gap-1 hover:underline" onClick={() => setVoters(true)}>
              <Users className="size-3.5" /> <Trans>See voters</Trans>
            </button>
            <button type="button" className="inline-flex items-center gap-1 hover:underline" onClick={exportCsv}>
              <Download className="size-3.5" /> <Trans>Export CSV</Trans>
            </button>
          </>
        )}
      </div>
      {voters && <VotersDialog postId={post.id} onClose={() => setVoters(false)} />}
    </div>
  );
}

function VotersDialog({ postId, onClose }: { postId: string; onClose: () => void }) {
  const data = useQuery(orpc.polls.voters.queryOptions({ input: { postId } }));
  const { t } = useLingui();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t`Voters`}>
      {data.data?.options.map((o) => (
        <section key={o.id} className="space-y-1.5">
          <h3 className="text-sm font-semibold">
            {o.label} <span className="font-normal text-muted-foreground">{o.voters.length}</span>
          </h3>
          {o.voters.length === 0 && (
            <p className="text-meta text-muted-foreground">
              <Trans>No one has picked this yet</Trans>
            </p>
          )}
          {o.voters.map((v) => (
            <div key={v.actor.id} className="flex items-center gap-2 text-sm">
              <ActorAvatar actor={v.actor} size={24} /> {v.actor.displayName}
              <span className="ml-auto text-meta text-muted-foreground">{formatTime(new Date(v.votedAt))}</span>
            </div>
          ))}
        </section>
      ))}
    </Dialog>
  );
}

/** Edit an existing post's poll (author, moderators): options stay locked once anyone voted. */
export function EditPollDialog({ post, onClose }: { post: Post; onClose: () => void }) {
  const queryClient = useQueryClient();
  const p: Poll | null = post.poll;
  const [draft, setDraft] = useState<PollDraft>(
    p ? { question: p.question, options: p.options.map((o) => o.label), closesAt: p.closesAt ? toLocalInput(new Date(p.closesAt)) : "", membersSeeResults: p.membersSeeResults } : emptyPoll(),
  );
  const [initialDeadline] = useState(draft.closesAt);
  const save = useMutation(orpc.polls.set.mutationOptions({ onSuccess: () => (void postsChanged(queryClient), onClose()) }));
  const parsed = pollInput(draft);
  const { t } = useLingui();
  // An untouched deadline is sent back exactly as it was (it may already have passed).
  const input = parsed && p && draft.closesAt === initialDeadline ? { ...parsed, closesAt: p.closesAt ? new Date(p.closesAt).toISOString() : null } : parsed;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={p ? t`Edit poll` : t`Add a poll`} className="w-[36rem]">
      <PollEditor value={draft} onChange={setDraft} locked={p?.optionsLocked} />
      {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {p && !p.optionsLocked && (
          <Button variant="ghost" onClick={() => save.mutate({ postId: post.id, poll: null })}>
            <Trans>Remove poll</Trans>
          </Button>
        )}
        <Button disabled={!input || save.isPending} onClick={() => input && save.mutate({ postId: post.id, poll: input })}>
          <Trans>Save</Trans>
        </Button>
      </div>
    </Dialog>
  );
}
