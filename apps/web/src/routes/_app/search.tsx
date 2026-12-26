import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Clock, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Trans, useLingui } from "@lingui/react/macro";
import { flatSearchPages, searchPageOptions } from "@terminus/client";
import { OnlyVisible } from "@/components/ai-answer";
import { AnswerBlock, HitRow, SEARCH_TABS, useAsk } from "@/components/search";
import { Button } from "@/components/ui/button";
import { LoadMore } from "@/components/ui/load-more";
import { EmptyState, QueryState } from "@/components/ui/states";
import { chipClass } from "@/components/ui/chip";
import { orpc } from "@/lib/api";
import { hasRelated, needsRelated, resultGroups, SEARCH_ORDER, type SearchType } from "@/lib/search";
import { cn } from "@/lib/utils";

type Filters = {
  spaceId?: string;
  sort?: "relevance" | "latest";
  kind?: "human" | "agent";
  spaceType?: "posts" | "chat" | "events" | "course";
  when?: "upcoming" | "past";
  courseId?: string;
};

export const Route = createFileRoute("/_app/search")({
  validateSearch: (search: Record<string, unknown>): { q?: string; type?: SearchType } => ({
    q: typeof search.q === "string" && search.q.trim() ? search.q : undefined,
    type: SEARCH_TABS.some((t) => t.type === search.type) ? (search.type as SearchType) : undefined,
  }),
  component: SearchPage,
});

const select = "h-9 rounded-lg border border-input bg-card px-2 text-sm";

/**
 * The search results page. It opens on what the quick search showed, a few of every type, and never on less; choosing a
 * type gives all of it, with that type's filters. Only content the member could open is ever shown.
 */
function SearchPage() {
  const { t, i18n } = useLingui();
  const { q = "", type } = Route.useSearch();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const [text, setText] = useState(q);
  const [filters, setFilters] = useState<Filters>({});
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (q !== typed.current) setText(q);
  }, [q]);
  useEffect(() => setFilters({}), [type]);
  const sidebar = useQuery(orpc.spaces.list.queryOptions());
  const courses = useQuery({ ...orpc.courses.list.queryOptions({ input: {} }), enabled: type === "lessons" });
  const recent = useQuery(orpc.search.recent.queryOptions());
  const clear = useMutation(orpc.search.clearRecent.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.search.recent.key() }) }));
  // Typing searches by itself after a pause; only a searched-for term (Enter, a recent search, ⌘K) is remembered.
  const typed = useRef<string | undefined>(undefined);
  // A few of every type: the "All" view, and which types have anything to filter to.
  const all = useQuery({ ...orpc.search.query.queryOptions({ input: { q, type: "all", limit: 5, record: q !== typed.current } }), enabled: q.length > 0, placeholderData: keepPreviousData });
  const allWords = all.data?.groups ?? [];
  const askAllRelated = !all.isPlaceholderData && needsRelated(allWords);
  const allRelated = useQuery({ ...orpc.search.query.queryOptions({ input: { q, type: "all", limit: 5, semantic: true } }), enabled: q.length > 0 && askAllRelated });
  // One type: everything, page by page.
  const results = useInfiniteQuery({
    ...orpc.search.query.infiniteOptions({ input: (cursor) => ({ q, type: type ?? "posts", limit: 20, cursor, ...filters }), ...searchPageOptions, select: flatSearchPages }),
    enabled: q.length > 0 && !!type,
  });
  const askTypeRelated = !!type && hasRelated(type) && results.data?.items.length === 0;
  const typeRelated = useQuery({ ...orpc.search.query.queryOptions({ input: { q, type: type ?? "posts", limit: 20, semantic: true, ...filters } }), enabled: q.length > 0 && askTypeRelated });
  useEffect(() => {
    const next = text.trim();
    if (next === q) return;
    const timer = setTimeout(() => {
      typed.current = next || undefined;
      navigate({ search: (prev) => ({ ...prev, q: next || undefined }), replace: true });
    }, 300);
    return () => clearTimeout(timer);
  }, [text, q]);
  useEffect(() => {
    if (all.isSuccess) queryClient.invalidateQueries({ queryKey: orpc.search.recent.key() });
  }, [all.isSuccess, q]);
  const ask = useAsk();
  const groups = resultGroups(allWords, askAllRelated ? allRelated.data?.groups : undefined);
  const typeItems = results.data?.items.length ? results.data.items : askTypeRelated ? (typeRelated.data?.groups[0]?.items ?? []) : [];
  const view = type ? results : all;
  const settled = type
    ? results.isSuccess && !(askTypeRelated && typeRelated.isPending)
    : all.isSuccess && !all.isPlaceholderData && !(askAllRelated && allRelated.isPending);
  const empty = settled && (type ? typeItems.length === 0 : groups.length === 0);
  const go = (next: { q?: string; type?: SearchType }) => navigate({ search: (prev) => ({ ...prev, ...next }) });
  const set = (patch: Filters) => setFilters((f) => ({ ...f, ...patch }));
  const tabOf = (of: SearchType) => SEARCH_TABS.find((tab) => tab.type === of)!;
  const labelOf = (of: SearchType) => i18n._(tabOf(of).label);
  const chips = SEARCH_ORDER.filter((of) => of === type || groups.some((g) => g.type === of));
  const postSpaces = sidebar.data?.spaces.filter((s) => (type === "events" ? s.type === "events" : s.type === "posts" || s.type === "events")) ?? [];
  const tabName = type ? labelOf(type) : "";

  return (
    <div className="mx-auto w-full max-w-2xl space-y-4">
      <h1 className="sr-only"><Trans>Search</Trans></h1>
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) {
            typed.current = undefined;
            go({ q: text.trim() });
          }
        }}
      >
        <div className="flex min-w-0 items-center gap-2.5 rounded-xl border border-input bg-card pr-1.5 pl-4 focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background">
          <Search className="size-5 shrink-0 text-muted-foreground" aria-hidden />
          <input ref={input} autoFocus={!q} enterKeyHint="search" className="h-12 min-w-0 flex-1 bg-transparent text-body outline-none" placeholder={t`Search the community`} value={text} onChange={(e) => setText(e.target.value)} aria-label={t`Search`} />
          {text ? (
            <Button
              variant="ghost"
              size="icon"
              aria-label={t`Clear search`}
              onClick={() => {
                setText("");
                input.current?.focus();
              }}
            >
              <X />
            </Button>
          ) : (
            <kbd className="mr-2 hidden rounded border px-1.5 text-xs text-muted-foreground lg:inline">⌘K</kbd>
          )}
        </div>
      </form>

      {!q && (
        <section className="space-y-1">
          {recent.data?.items.length ? (
            <>
              <div className="flex items-center justify-between">
                <h2 className="px-2 text-sm font-medium text-muted-foreground"><Trans>Recent searches</Trans></h2>
                <Button size="sm" variant="ghost" onClick={() => clear.mutate({})}>
                  <Trans>Clear</Trans>
                </Button>
              </div>
              {recent.data.items.map((r) => (
                <button key={r.query} type="button" className="flex min-h-10 w-full items-center gap-3 rounded-xl px-2 py-2 text-left text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring" onClick={() => go({ q: r.query })}>
                  <Clock className="size-4 shrink-0 text-muted-foreground" /> <span className="min-w-0 truncate">{r.query}</span>
                </button>
              ))}
            </>
          ) : (
            <p className="py-8 text-center text-sm text-muted-foreground">
              <Trans>No searches yet.</Trans> <span className="hidden lg:inline"><Trans>You can also press ⌘K on any page to search.</Trans></span>
            </p>
          )}
        </section>
      )}

      {q && (
        <>
          {(chips.length > 0 || !!type) && (
            <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0" role="group" aria-label={t`Result type`}>
              <button type="button" aria-pressed={!type} onClick={() => go({ type: undefined })} className={cn(chipClass(!type), "h-8 shrink-0 px-3 text-sm whitespace-nowrap")}>
                <Trans>All</Trans>
              </button>
              {chips.map((of) => (
                <button key={of} type="button" aria-pressed={of === type} onClick={() => go({ type: of })} className={cn(chipClass(of === type), "h-8 shrink-0 px-3 text-sm whitespace-nowrap")}>
                  {labelOf(of)}
                </button>
              ))}
            </div>
          )}

          {type && type !== "messages" && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {(type === "posts" || type === "comments" || type === "events") && (
                <select className={select} value={filters.spaceId ?? ""} onChange={(e) => set({ spaceId: e.target.value || undefined })} aria-label={t`Space`}>
                  <option value="">{t`All spaces`}</option>
                  {postSpaces.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              )}
              {type === "posts" && (
                <select className={select} value={filters.sort ?? "relevance"} onChange={(e) => set({ sort: e.target.value as Filters["sort"] })} aria-label={t`Sort`}>
                  <option value="relevance">{t`Most relevant`}</option>
                  <option value="latest">{t`Latest`}</option>
                </select>
              )}
              {type === "members" && (
                <select className={select} value={filters.kind ?? ""} onChange={(e) => set({ kind: (e.target.value || undefined) as Filters["kind"] })} aria-label={t`Member type`}>
                  <option value="">{t`All members`}</option>
                  <option value="human">{t`Humans only`}</option>
                  <option value="agent">{t`Agents only`}</option>
                </select>
              )}
              {type === "spaces" && (
                <select className={select} value={filters.spaceType ?? ""} onChange={(e) => set({ spaceType: (e.target.value || undefined) as Filters["spaceType"] })} aria-label={t`Space type`}>
                  <option value="">{t`All types`}</option>
                  <option value="posts">{t`Post spaces`}</option>
                  <option value="chat">{t`Chat spaces`}</option>
                  <option value="events">{t`Event spaces`}</option>
                  <option value="course">{t`Courses`}</option>
                </select>
              )}
              {type === "events" && (
                <select className={select} value={filters.when ?? ""} onChange={(e) => set({ when: (e.target.value || undefined) as Filters["when"] })} aria-label={t`Time`}>
                  <option value="">{t`Any time`}</option>
                  <option value="upcoming">{t`Upcoming`}</option>
                  <option value="past">{t({ message: "Ended", context: "event status" })}</option>
                </select>
              )}
              {type === "lessons" && (
                <select className={select} value={filters.courseId ?? ""} onChange={(e) => set({ courseId: e.target.value || undefined })} aria-label={t`Course`}>
                  <option value="">{t`All courses`}</option>
                  {courses.data?.items.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              )}
              {Object.values(filters).some(Boolean) && (
                <Button size="sm" variant="ghost" onClick={() => setFilters({})}>
                  <X /> <Trans>Clear filters</Trans>
                </Button>
              )}
            </div>
          )}

          {q.length >= 2 &&
            (ask.data || ask.isPending ? (
              <AnswerBlock answer={ask.data} pending={ask.isPending} />
            ) : (
              !empty && (
                <button type="button" className="flex w-full flex-wrap items-center gap-2 rounded-xl border bg-card px-4 py-3 text-left text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring" onClick={() => ask.mutate({ q })}>
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-[28%] border-[1.5px] border-input bg-muted text-xs font-semibold text-agent-mark">AI</span> <span className="min-w-32 flex-1 break-words"><Trans>Ask AI: "{q}"</Trans></span><span className="ml-auto shrink-0 text-xs text-muted-foreground"><OnlyVisible /></span>
                </button>
              )
            ))}

          {!view.data && <QueryState query={view} />}
          {empty && (
            <EmptyState
              icon={Search}
              title={type ? t`No results for "${q}" in ${tabName}` : t`No results for "${q}"`}
              description={t`Try different keywords, or ask AI directly.`}
              action={
                <Button size="sm" variant="outline" onClick={() => ask.mutate({ q })} disabled={ask.isPending || q.length < 2}>
                  <Trans>Ask AI</Trans>
                </Button>
              }
            />
          )}

          {!type &&
            groups.map((g) => {
              const name = labelOf(g.type);
              return (
                <section key={g.type} className="space-y-1" aria-label={name}>
                  <div className="flex min-h-8 items-center justify-between gap-2 px-1">
                    <h2 className="text-sm font-semibold">{name}</h2>
                    <Button size="sm" variant="link" className="h-8 px-2" aria-label={t`See all: ${name}`} onClick={() => go({ type: g.type })}>
                      <Trans>See all</Trans>
                    </Button>
                  </div>
                  <div className="rounded-xl border bg-card p-1">
                    {g.items.map((hit) => (
                      <HitRow key={`${hit.type}:${hit.id}`} hit={hit} q={q} />
                    ))}
                  </div>
                </section>
              );
            })}

          {type && typeItems.length > 0 && (
            <div className="rounded-xl border bg-card p-1">
              {typeItems.map((hit) => (
                <HitRow key={`${hit.type}:${hit.id}`} hit={hit} q={q} />
              ))}
            </div>
          )}
          {type && !!results.data?.items.length && <LoadMore query={results} />}
        </>
      )}
    </div>
  );
}
