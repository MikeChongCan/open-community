import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { BookOpen, CalendarDays, Clock, FileText, Hash, MessageSquare, MessagesSquare, Search, Sparkles, UserRound } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatTime, highlightParts, titleText, type Client } from "@terminus/client";
import { AiAnswer, OnlyVisible } from "@/components/ai-answer";
import { ActorAvatar } from "@/components/actor";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/states";
import { Badge } from "@/components/ui/badge";
import { resultGroups, type SearchType } from "@/lib/search";

export type SearchHit = Awaited<ReturnType<Client["search"]["query"]>>["groups"][number]["items"][number];
export type { SearchType };
type Answer = Awaited<ReturnType<Client["search"]["ask"]>>;

export const SEARCH_TABS: { type: SearchType; label: MessageDescriptor; icon: ReactNode }[] = [
  { type: "posts", label: msg`Posts`, icon: <FileText className="size-4" /> },
  { type: "comments", label: msg`Comments`, icon: <MessageSquare className="size-4" /> },
  { type: "messages", label: msg`Messages`, icon: <MessagesSquare className="size-4" /> },
  { type: "members", label: msg`Members`, icon: <UserRound className="size-4" /> },
  { type: "spaces", label: msg`Spaces`, icon: <Hash className="size-4" /> },
  { type: "events", label: msg`Events`, icon: <CalendarDays className="size-4" /> },
  { type: "lessons", label: msg`Lessons`, icon: <BookOpen className="size-4" /> },
];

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
      <mark key={i} className="rounded-sm bg-foreground/10 font-semibold text-foreground">
        {part.text}
      </mark>
    ) : (
      part.text
    ),
  );
}

/** Hits led by the person who wrote them (or the member found) rather than by the type's icon. */
const PERSON_LED: ReadonlySet<SearchType> = new Set(["members", "posts", "comments", "messages"]);

/** One result row: the person (or the type's icon), title, where it is, and the matching text (the words of `q` marked). */
export function HitRow({ hit, q, onClick }: { hit: SearchHit; q?: string; onClick?: () => void }) {
  const where = [hit.spaceName, hit.courseName && hit.courseName !== hit.spaceName ? hit.courseName : null].filter(Boolean).join(" · ");
  const { t } = useLingui();
  return (
    <HitLink hit={hit} onClick={onClick} className="flex gap-3 rounded-xl px-3 py-2.5 hover:bg-muted">
      <span className="mt-0.5 flex w-7 shrink-0 justify-center text-muted-foreground">{hit.actor && PERSON_LED.has(hit.type) ? <ActorAvatar actor={hit.actor} size={28} showLevel={false} /> : <span className="flex size-7 items-center justify-center">{ICONS[hit.type]}</span>}</span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <span className="truncate">
            <Highlight text={titleText(hit.title)} q={q} />
          </span>
          {hit.visibility === "private" && !hit.isMember && <Badge className="font-normal">{t`Private`}</Badge>}
          {hit.semantic && <Badge className="font-normal">{t`Related`}</Badge>}
        </span>
        {hit.snippet && (
          <span className="line-clamp-2 text-meta text-muted-foreground">
            <Highlight text={hit.snippet} q={q} />
          </span>
        )}
        <span className="text-meta text-muted-foreground">
          {[hit.type === "posts" || hit.type === "comments" || hit.type === "messages" ? hit.actor?.displayName : null, where, hit.startsAt ? formatTime(new Date(hit.startsAt)) : null]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
    </HitLink>
  );
}

/** The "Ask AI" answer block: the answer (when a model is configured) and its numbered sources. */
export function AnswerBlock({ answer, pending, onNavigate }: { answer: Answer | undefined; pending: boolean; onNavigate?: () => void }) {
  const { t } = useLingui();
  if (pending) return <div role="status" aria-label={t`AI is searching`}><Skeleton className="h-24 rounded-xl" /></div>;
  if (!answer) return null;
  return (
    <AiAnswer className="space-y-3 rounded-xl border bg-sidebar p-4">
      <div className="flex items-center gap-2 text-sm font-medium">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-[28%] border-[1.5px] border-input bg-muted text-xs font-semibold text-agent-mark">{t({ message: "AI", comment: "One-glyph avatar of the community agent in the Ask AI entry" })}</span>{" "}
        <Trans comment="Name shown above the community agent's answer">AI assistant</Trans>
      </div>
      {answer.answer ? (
        <p className="text-body whitespace-pre-wrap">{answer.answer}</p>
      ) : answer.citations.length ? (
        <p className="text-sm text-muted-foreground">
          <Trans>Here's the most relevant content in the community:</Trans>
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          <Trans>Nothing relevant found in the community yet.</Trans>
        </p>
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
    </AiAnswer>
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
 * ⌘K quick search (design v0.4: Command with the "Ask AI" answer on top): recent searches, a few results of each
 * type as you type, "Ask AI" for the question, and Enter for the full results page.
 */
export function CommandSearch({ open, onOpenChange, onAsk }: { open: boolean; onOpenChange: (open: boolean) => void; onAsk: (q: string) => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t } = useLingui();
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
  const groups = resultGroups(results.data?.groups ?? []);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-overlay" />
        <DialogPrimitive.Popup initialFocus={inputRef} className="fixed top-[12vh] left-1/2 z-50 flex max-h-[72vh] w-[40rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-xl border bg-popover shadow-modal">
          <DialogPrimitive.Title className="sr-only">
            <Trans>Search</Trans>
          </DialogPrimitive.Title>
          <form
            className="flex items-center gap-2 border-b px-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (q.trim()) goToPage(q.trim());
            }}
          >
            <Search className="size-4 shrink-0 text-muted-foreground" />
            <input aria-label={t`Search or ask AI`} ref={inputRef} className="my-1.5 h-9 min-w-0 flex-1 rounded-sm bg-transparent text-body outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background" placeholder={t`Search posts, messages, members, spaces, events, lessons, or ask AI`} value={q} onChange={(e) => setQ(e.target.value)} />
            <kbd className="shrink-0 rounded border px-1.5 text-xs text-muted-foreground">Esc</kbd>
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
                <Sparkles className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 break-words">
                  <AskLine q={q.trim()} />
                  <span className="block text-meta text-muted-foreground">
                    <OnlyVisible />
                  </span>
                </span>
              </button>
            )}
            {!q.trim() &&
              (recent.data?.items.length ? (
                <div>
                  <p className="px-3 py-1.5 text-meta font-medium text-muted-foreground">
                    <Trans>Recent searches</Trans>
                  </p>
                  {recent.data.items.map((r) => (
                    <button key={r.query} type="button" className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => goToPage(r.query)}>
                      <Clock className="size-4 shrink-0 text-muted-foreground" /> <span className="min-w-0 truncate">{r.query}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                  <Trans>Type to start searching. Press Enter to see all results.</Trans>
                </p>
              ))}
            {groups.map((g) => (
              <div key={g.type}>
                <p className="px-3 py-1.5 text-meta font-medium text-muted-foreground">{t(SEARCH_TABS.find((tab) => tab.type === g.type)!.label)}</p>
                {g.items.map((hit) => (
                  <HitRow key={`${hit.type}:${hit.id}`} hit={hit} q={term} onClick={close} />
                ))}
              </div>
            ))}
            {term && results.data && groups.length === 0 && (
              <p className="px-3 py-6 text-center text-sm break-words text-muted-foreground">
                <Trans>No results for "{term}".</Trans>
              </p>
            )}
            {q.trim() && (
              <button type="button" className={cn("mt-1 w-full rounded-xl px-3 py-2 text-left text-sm break-words text-accent-foreground hover:bg-muted")} onClick={() => goToPage(q.trim())}>
                <AllResultsLine q={q.trim()} />
              </button>
            )}
          </div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

const AskLine = ({ q }: { q: string }) => (
  <Trans>
    Ask AI: <span className="font-medium">{q}</span>
  </Trans>
);

const AllResultsLine = ({ q }: { q: string }) => <Trans>See all results for "{q}" ↵</Trans>;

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
