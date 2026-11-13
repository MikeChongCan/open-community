import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { BookOpen, CalendarDays, Clock, FileText, Hash, MessageSquare, MessagesSquare, Search, ShieldCheck, Sparkles, UserRound } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { highlightParts, type Client } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";

export type SearchHit = Awaited<ReturnType<Client["search"]["query"]>>["groups"][number]["items"][number];
export type SearchType = SearchHit["type"];
type Answer = Awaited<ReturnType<Client["search"]["ask"]>>;

export const SEARCH_TABS: { type: SearchType; label: string; icon: ReactNode }[] = [
  { type: "posts", label: "帖子", icon: <FileText className="size-4" /> },
  { type: "comments", label: "评论", icon: <MessageSquare className="size-4" /> },
  { type: "messages", label: "消息", icon: <MessagesSquare className="size-4" /> },
  { type: "members", label: "成员", icon: <UserRound className="size-4" /> },
  { type: "spaces", label: "空间", icon: <Hash className="size-4" /> },
  { type: "events", label: "活动", icon: <CalendarDays className="size-4" /> },
  { type: "lessons", label: "课时", icon: <BookOpen className="size-4" /> },
];

/** The fixed line under every answer block (design v0.4 §5 rule 8). */
export const ONLY_VISIBLE = "只基于你能看到的内容";

/** Where a hit (or a citation) opens. */
export function HitLink({ hit, children, className, onClick }: { hit: Pick<SearchHit, "type" | "id" | "postId" | "spaceId"> & { roomId?: string | null }; children: ReactNode; className?: string; onClick?: () => void }) {
  const common = { className, onClick };
  switch (hit.type) {
    case "posts":
    case "comments":
      return (
        <Link to="/posts/$postId" params={{ postId: hit.postId ?? hit.id }} hash={hit.type === "comments" ? `comment-${hit.id}` : undefined} {...common}>
          {children}
        </Link>
      );
    case "messages":
      // A chat space's conversation lives in the space; a DM opens as itself.
      return hit.spaceId ? (
        <Link to="/spaces/$spaceId" params={{ spaceId: hit.spaceId }} {...common}>
          {children}
        </Link>
      ) : (
        <Link to="/messages/$roomId" params={{ roomId: hit.roomId ?? "" }} search={{ thread: undefined }} {...common}>
          {children}
        </Link>
      );
    case "events":
      return (
        <Link to="/events/$eventId" params={{ eventId: hit.id }} {...common}>
          {children}
        </Link>
      );
    case "lessons":
      return (
        <Link to="/lessons/$lessonId" params={{ lessonId: hit.id }} {...common}>
          {children}
        </Link>
      );
    case "members":
      return (
        <Link to="/members/$actorId" params={{ actorId: hit.id }} {...common}>
          {children}
        </Link>
      );
    case "spaces":
      return (
        <Link to="/spaces/$spaceId" params={{ spaceId: hit.id }} {...common}>
          {children}
        </Link>
      );
  }
}

const ICONS = Object.fromEntries(SEARCH_TABS.map((t) => [t.type, t.icon])) as Record<SearchType, ReactNode>;

/** `text` with the words of the search `q` marked. */
export function Highlight({ text, q }: { text: string; q?: string }) {
  if (!q) return text;
  return highlightParts(text, q).map((part, i) =>
    part.hit ? (
      <mark key={i} className="rounded-sm bg-primary/20 text-inherit">
        {part.text}
      </mark>
    ) : (
      part.text
    ),
  );
}

/** One result row: the person (or the type's icon), title, where it is, and the matching text (the words of `q` marked). */
export function HitRow({ hit, q, onClick }: { hit: SearchHit; q?: string; onClick?: () => void }) {
  const where = [hit.spaceName, hit.courseName && hit.courseName !== hit.spaceName ? hit.courseName : null].filter(Boolean).join(" · ");
  return (
    <HitLink hit={hit} onClick={onClick} className="flex gap-3 rounded-xl px-3 py-2.5 hover:bg-muted">
      <span className="mt-0.5 shrink-0 text-muted-foreground">{hit.actor && (hit.type === "members" || hit.type === "comments" || hit.type === "messages") ? <ActorAvatar actor={hit.actor} size={28} /> : ICONS[hit.type]}</span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-sm font-medium">
          <span className="truncate">
            <Highlight text={hit.title} q={q} />
          </span>
          {hit.visibility === "private" && !hit.isMember && <span className="rounded-sm bg-muted px-1.5 text-xs font-normal text-muted-foreground">私密</span>}
          {hit.semantic && <span className="rounded-sm bg-muted px-1.5 text-xs font-normal text-muted-foreground">相关</span>}
        </span>
        {hit.snippet && (
          <span className="line-clamp-2 text-meta text-muted-foreground">
            <Highlight text={hit.snippet} q={q} />
          </span>
        )}
        <span className="text-xs text-muted-foreground">
          {[hit.type === "posts" || hit.type === "comments" || hit.type === "messages" ? hit.actor?.displayName : null, where, hit.startsAt ? new Date(hit.startsAt).toLocaleString("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" }) : null]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
    </HitLink>
  );
}

/** The "问知了" answer block: the answer (when a model is configured) and its numbered sources, with the fixed note. */
export function AnswerBlock({ answer, pending, onNavigate }: { answer: Answer | undefined; pending: boolean; onNavigate?: () => void }) {
  if (pending) return <div className="h-24 animate-pulse rounded-2xl bg-muted" aria-label="知了正在查找" />;
  if (!answer) return null;
  return (
    <div className="space-y-3 rounded-xl border bg-sidebar p-4">
      <div className="flex items-center gap-2 text-sm font-medium">
        <span className="flex size-6 items-center justify-center rounded-[7px] border border-input bg-muted text-xs">知</span> 知了
      </div>
      {answer.answer ? (
        <p className="text-body whitespace-pre-wrap">{answer.answer}</p>
      ) : answer.citations.length ? (
        <p className="text-sm text-muted-foreground">下面是社区里最相关的内容：</p>
      ) : (
        <p className="text-sm text-muted-foreground">社区里还没有找到相关内容。</p>
      )}
      {answer.citations.length > 0 && (
        <ol className="space-y-1.5">
          {answer.citations.map((c) => (
            <li key={`${c.type}:${c.id}`}>
              <HitLink hit={c} onClick={onNavigate} className="flex gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-muted">
                <span className="shrink-0 text-muted-foreground tabular-nums">[{c.n}]</span>
                <span className="min-w-0">
                  <span className="font-medium">{c.title}</span>
                  {c.spaceName && <span className="text-muted-foreground"> · {c.spaceName}</span>}
                  <span className="line-clamp-2 text-meta text-muted-foreground">{c.snippet}</span>
                </span>
              </HitLink>
            </li>
          ))}
        </ol>
      )}
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <ShieldCheck className="size-3.5" /> {ONLY_VISIBLE}
      </p>
    </div>
  );
}

export function useAsk() {
  return useMutation(orpc.search.ask.mutationOptions());
}

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * ⌘K quick search (design v0.4: Command with the "问知了" answer on top): recent searches, a few results of each
 * type as you type, "问知了" for the question, and Enter for the full results page.
 */
export function CommandSearch({ open, onOpenChange, onAsk }: { open: boolean; onOpenChange: (open: boolean) => void; onAsk: (q: string) => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [q, setQ] = useState("");
  const term = useDebounced(q.trim(), 200);
  const recent = useQuery({ ...orpc.search.recent.queryOptions(), enabled: open });
  const results = useQuery({ ...orpc.search.query.queryOptions({ input: { q: term, type: "all", limit: 3 } }), enabled: open && term.length > 0 });
  const inputRef = useRef<HTMLInputElement>(null);
  const close = () => onOpenChange(false);
  const goToPage = (query: string) => {
    close();
    queryClient.invalidateQueries({ queryKey: orpc.search.recent.key() });
    navigate({ to: "/search", search: { q: query, type: undefined } });
  };
  useEffect(() => {
    if (open) setQ("");
  }, [open]);
  const groups = results.data?.groups.filter((g) => g.items.length) ?? [];
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 bg-overlay" />
        <DialogPrimitive.Popup initialFocus={inputRef} className="fixed top-[12vh] left-1/2 flex max-h-[72vh] w-[40rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-2xl border bg-background shadow-xl">
          <DialogPrimitive.Title className="sr-only">搜索</DialogPrimitive.Title>
          <form
            className="flex items-center gap-2 border-b px-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (q.trim()) goToPage(q.trim());
            }}
          >
            <Search className="size-4 text-muted-foreground" />
            <input ref={inputRef} className="h-12 flex-1 bg-transparent text-body outline-none" placeholder="搜索帖子、消息、成员、空间、活动、课时，或问知了" value={q} onChange={(e) => setQ(e.target.value)} />
            <kbd className="rounded border px-1.5 text-xs text-muted-foreground">Esc</kbd>
          </form>
          <div className="overflow-y-auto p-2">
            {q.trim().length >= 2 && (
              <button
                type="button"
                className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm hover:bg-muted"
                onClick={() => {
                  close();
                  onAsk(q.trim());
                }}
              >
                <Sparkles className="size-4 text-muted-foreground" />
                <span>
                  问知了：<span className="font-medium">{q.trim()}</span>
                  <span className="block text-xs text-muted-foreground">{ONLY_VISIBLE}</span>
                </span>
              </button>
            )}
            {!q.trim() &&
              (recent.data?.items.length ? (
                <div>
                  <p className="px-3 py-1.5 text-xs font-medium text-muted-foreground">最近搜索</p>
                  {recent.data.items.map((r) => (
                    <button key={r.query} type="button" className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => goToPage(r.query)}>
                      <Clock className="size-4 text-muted-foreground" /> {r.query}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="px-3 py-6 text-center text-sm text-muted-foreground">输入关键词开始搜索，按 Enter 查看全部结果。</p>
              ))}
            {groups.map((g) => (
              <div key={g.type}>
                <p className="px-3 py-1.5 text-xs font-medium text-muted-foreground">{SEARCH_TABS.find((t) => t.type === g.type)!.label}</p>
                {g.items.map((hit) => (
                  <HitRow key={`${hit.type}:${hit.id}`} hit={hit} q={term} onClick={close} />
                ))}
              </div>
            ))}
            {term && results.data && groups.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">没有找到「{term}」的结果。</p>}
            {q.trim() && (
              <button type="button" className={cn("mt-1 w-full rounded-xl px-3 py-2 text-left text-sm text-accent-foreground hover:bg-muted")} onClick={() => goToPage(q.trim())}>
                查看「{q.trim()}」的全部结果 ↵
              </button>
            )}
          </div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** Opens ⌘K (Ctrl+K elsewhere) from anywhere in the app. */
export function useCommandKey(onOpen: () => void) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onOpen();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onOpen]);
}
