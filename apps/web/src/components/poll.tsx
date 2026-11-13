import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart3, Download, Plus, Timer, Users, X } from "lucide-react";
import { useEffect, useState } from "react";
import { ActorAvatar } from "@/components/actor";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { client, orpc } from "@/lib/api";
import { formatTime, fromLocalInput, toLocalInput, type Post } from "@/lib/posts";
import { cn } from "@/lib/utils";

type Poll = NonNullable<Post["poll"]>;
export type PollDraft = { question: string; options: string[]; closesAt: string; membersSeeResults: boolean };

export const emptyPoll = (): PollDraft => ({ question: "", options: ["", ""], closesAt: "", membersSeeResults: true });

/** The draft as the API takes it, or null while incomplete. */
export function pollInput(d: PollDraft) {
  const options = d.options.map((o) => o.trim()).filter(Boolean);
  if (!d.question.trim() || options.length < 2) return null;
  return { question: d.question.trim(), options, closesAt: d.closesAt ? fromLocalInput(d.closesAt) : null, membersSeeResults: d.membersSeeResults };
}

const field = "w-full rounded-lg border border-input bg-transparent px-3 py-1.5 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

/** Composer part (design v0.4 composer board): question, 2–5 options, optional deadline, results switch. */
export function PollEditor({ value, onChange, onRemove, locked = false }: { value: PollDraft; onChange: (d: PollDraft) => void; onRemove?: () => void; locked?: boolean }) {
  const set = (patch: Partial<PollDraft>) => onChange({ ...value, ...patch });
  return (
    <div className="space-y-2 rounded-xl border bg-sidebar p-3">
      <div className="flex items-center gap-2">
        <BarChart3 className="size-4 text-muted-foreground" />
        <input className={cn(field, "font-medium")} placeholder="投票问题，例如：你们的活动多久一次？" maxLength={300} value={value.question} onChange={(e) => set({ question: e.target.value })} />
        {onRemove && (
          <Button size="icon" variant="ghost" aria-label="移除投票" onClick={onRemove}>
            <X />
          </Button>
        )}
      </div>
      {value.options.map((o, i) => (
        <div key={i} className="flex items-center gap-2 pl-6">
          <input
            className={field}
            placeholder={`选项 ${i + 1}`}
            maxLength={100}
            value={o}
            disabled={locked}
            onChange={(e) => set({ options: value.options.map((x, j) => (j === i ? e.target.value : x)) })}
          />
          {!locked && value.options.length > 2 && (
            <Button size="icon" variant="ghost" aria-label={`删除选项 ${i + 1}`} onClick={() => set({ options: value.options.filter((_, j) => j !== i) })}>
              <X />
            </Button>
          )}
        </div>
      ))}
      {locked && <p className="pl-6 text-xs text-muted-foreground">已经有人投票，选项不能再改。</p>}
      <div className="flex flex-wrap items-center gap-3 pl-6 text-sm">
        {!locked && value.options.length < 5 && (
          <Button size="sm" variant="ghost" onClick={() => set({ options: [...value.options, ""] })}>
            <Plus /> 添加选项
          </Button>
        )}
        <label className="flex items-center gap-1.5 text-muted-foreground">
          <Timer className="size-4" /> 截止
          <input type="datetime-local" className="rounded-md border border-input bg-transparent px-2 py-1 text-sm" min={toLocalInput(new Date())} value={value.closesAt} onChange={(e) => set({ closesAt: e.target.value })} />
        </label>
        <label className="flex items-center gap-1.5 text-muted-foreground">
          <input type="checkbox" checked={value.membersSeeResults} onChange={(e) => set({ membersSeeResults: e.target.checked })} /> 成员可见结果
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
  // (it showed "撤销投票（17 秒）" for a 15-second window).
  return active ? Date.now() : now;
}

function countdown(ms: number) {
  const m = Math.floor(ms / 60_000);
  if (m >= 60 * 24) return `${Math.floor(m / 1440)} 天 ${Math.floor((m % 1440) / 60)} 小时后截止`;
  if (m >= 60) return `${Math.floor(m / 60)} 小时 ${m % 60} 分后截止`;
  return `${m} 分 ${Math.floor((ms % 60_000) / 1000)} 秒后截止`;
}

/** The poll card inside a post: vote (people), results when allowed, 15-second undo, voters and CSV for the creator and staff. */
export function PollCard({ post }: { post: Post }) {
  const poll = post.poll!;
  const queryClient = useQueryClient();
  const me = useQuery(orpc.me.get.queryOptions());
  const [voters, setVoters] = useState(false);
  const opts = { onSuccess: () => queryClient.invalidateQueries(), onError: (e: Error) => alert(e.message) };
  const vote = useMutation(orpc.polls.vote.mutationOptions(opts));
  const undo = useMutation(orpc.polls.undoVote.mutationOptions(opts));
  const closesAt = poll.closesAt ? new Date(poll.closesAt).getTime() : null;
  const undoUntil = poll.myVote?.undoUntil ? new Date(poll.myVote.undoUntil).getTime() : null;
  const now = useNow((!!closesAt && !poll.closed) || !!undoUntil);
  const closed = poll.closed || (closesAt !== null && closesAt <= now);
  const canUndo = undoUntil !== null && undoUntil > now && !closed;
  const canVote = !poll.myVote && !closed && post.status === "published" && me.data?.kind === "human";
  const showResults = poll.canSeeResults && (!!poll.myVote || closed || !canVote);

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
                disabled={!canVote || vote.isPending}
                onClick={() => vote.mutate({ postId: post.id, optionId: o.id })}
                className={cn(
                  "relative flex h-10 w-full items-center overflow-hidden rounded-lg border px-3 text-left text-sm",
                  canVote ? "hover:border-primary/50 hover:bg-muted" : "cursor-default",
                  mine && "border-primary/50",
                )}
              >
                {showResults && <span className="absolute inset-y-0 left-0 bg-accent" style={{ width: `${pct}%` }} aria-hidden />}
                <span className="relative flex-1">
                  {o.label}
                  {mine && <span className="ml-2 text-xs text-accent-foreground">我的选择</span>}
                </span>
                {showResults && <span className="relative text-meta tabular-nums text-muted-foreground">{pct}% · {o.votes}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
        {poll.totalVotes !== null && <span>{poll.totalVotes} 票</span>}
        {!poll.canSeeResults && <span>结果只对发起人和管理员可见</span>}
        {closed ? <span>投票已截止</span> : closesAt ? <span>{countdown(closesAt - now)}（{formatTime(new Date(closesAt))}）</span> : null}
        {canUndo && (
          <button type="button" className="font-medium text-foreground underline" onClick={() => undo.mutate({ postId: post.id })}>
            撤销投票（{Math.ceil((undoUntil! - now) / 1000)} 秒）
          </button>
        )}
        {poll.canSeeVoters && (
          <>
            <button type="button" className="ml-auto inline-flex items-center gap-1 hover:underline" onClick={() => setVoters(true)}>
              <Users className="size-3.5" /> 查看投票人
            </button>
            <button type="button" className="inline-flex items-center gap-1 hover:underline" onClick={exportCsv}>
              <Download className="size-3.5" /> 导出 CSV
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
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="投票人">
      {data.data?.options.map((o) => (
        <section key={o.id} className="space-y-1.5">
          <h3 className="text-sm font-semibold">
            {o.label} <span className="font-normal text-muted-foreground">{o.voters.length}</span>
          </h3>
          {o.voters.length === 0 && <p className="text-meta text-muted-foreground">还没有人选</p>}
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
  const save = useMutation(orpc.polls.set.mutationOptions({ onSuccess: () => (queryClient.invalidateQueries(), onClose()) }));
  const parsed = pollInput(draft);
  // An untouched deadline is sent back exactly as it was (it may already have passed).
  const input = parsed && p && draft.closesAt === initialDeadline ? { ...parsed, closesAt: p.closesAt ? new Date(p.closesAt).toISOString() : null } : parsed;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={p ? "编辑投票" : "添加投票"} className="w-[36rem]">
      <PollEditor value={draft} onChange={setDraft} locked={p?.optionsLocked} />
      {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
      <div className="flex justify-end gap-2">
        {p && !p.optionsLocked && (
          <Button variant="ghost" onClick={() => save.mutate({ postId: post.id, poll: null })}>
            移除投票
          </Button>
        )}
        <Button disabled={!input || save.isPending} onClick={() => input && save.mutate({ postId: post.id, poll: input })}>
          保存
        </Button>
      </div>
    </Dialog>
  );
}
