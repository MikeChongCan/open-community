import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Clock, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { flatSearchPages, searchPageOptions } from "@terminus/client";
import { AnswerBlock, HitRow, ONLY_VISIBLE, SEARCH_TABS, useAsk, type SearchType } from "@/components/search";
import { Button } from "@/components/ui/button";
import { LoadMore } from "@/components/ui/load-more";
import { EmptyState, ErrorState, SkeletonList } from "@/components/ui/states";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";

type Filters = {
  spaceId?: string;
  sort?: "relevance" | "latest";
  semantic?: boolean;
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

const select = "rounded-lg border border-input bg-transparent px-2 py-1.5 text-sm";

/**
 * The search results page (design v0.4 §9 §10): a tab per type, each with its own filters, the "问知了" answer
 * block on request, and the member's last five searches. Only content the member could open is ever shown.
 */
function SearchPage() {
  const { q = "", type = "posts" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const [text, setText] = useState(q);
  const [filters, setFilters] = useState<Filters>({});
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
  const results = useInfiniteQuery({
    ...orpc.search.query.infiniteOptions({ input: (cursor) => ({ q, type, limit: 20, record: q !== typed.current, cursor, ...filters }), ...searchPageOptions, select: flatSearchPages }),
    enabled: q.length > 0,
  });
  useEffect(() => {
    const next = text.trim();
    if (next === q) return;
    const t = setTimeout(() => {
      typed.current = next || undefined;
      navigate({ search: (prev) => ({ ...prev, q: next || undefined }), replace: true });
    }, 300);
    return () => clearTimeout(t);
  }, [text, q]);
  useEffect(() => {
    if (results.isSuccess) queryClient.invalidateQueries({ queryKey: orpc.search.recent.key() });
  }, [results.isSuccess, q]);
  const ask = useAsk();
  const items = results.data?.items ?? [];
  const go = (next: { q?: string; type?: SearchType }) => navigate({ search: (prev) => ({ ...prev, ...next }) });
  const set = (patch: Filters) => setFilters((f) => ({ ...f, ...patch }));
  const postSpaces = sidebar.data?.spaces.filter((s) => (type === "events" ? s.type === "events" : s.type === "posts" || s.type === "events")) ?? [];

  return (
    <div className="space-y-5">
      <h1 className="font-heading text-title">搜索</h1>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) {
            typed.current = undefined;
            go({ q: text.trim() });
          }
        }}
      >
        <div className="flex flex-1 items-center gap-2 rounded-lg border border-input px-3 focus-within:ring-[3px] focus-within:ring-ring/50">
          <Search className="size-4 text-muted-foreground" />
          <input className="h-10 flex-1 bg-transparent text-body outline-none" placeholder="搜索帖子、评论、消息、成员、空间、活动、课时" value={text} onChange={(e) => setText(e.target.value)} aria-label="搜索" />
          <kbd className="hidden rounded border px-1.5 text-xs text-muted-foreground sm:inline">⌘K</kbd>
        </div>
        <Button type="submit">搜索</Button>
      </form>

      {!q && (
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-muted-foreground">最近搜索</h2>
            {!!recent.data?.items.length && (
              <Button size="sm" variant="ghost" onClick={() => clear.mutate({})}>
                清除
              </Button>
            )}
          </div>
          {recent.data?.items.length ? (
            recent.data.items.map((r) => (
              <button key={r.query} type="button" className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-muted" onClick={() => go({ q: r.query })}>
                <Clock className="size-4 text-muted-foreground" /> {r.query}
              </button>
            ))
          ) : (
            <p className="text-sm text-muted-foreground">还没有搜索记录。在任何页面按 ⌘K 也能搜索。</p>
          )}
        </section>
      )}

      {q && (
        <>
          {q.length >= 2 &&
            (ask.data || ask.isPending ? (
              <AnswerBlock answer={ask.data} pending={ask.isPending} />
            ) : (
              <button type="button" className="flex w-full items-center gap-2 rounded-xl border border-dashed px-4 py-3 text-left text-sm hover:bg-muted" onClick={() => ask.mutate({ q })}>
                <span className="flex size-6 shrink-0 items-center justify-center rounded-[7px] bg-foreground text-xs font-semibold text-background">知</span> 问知了：「{q}」<span className="ml-auto text-xs text-muted-foreground">{ONLY_VISIBLE}</span>
              </button>
            ))}
          <div className="flex gap-1 overflow-x-auto border-b" role="tablist" aria-label="结果类型">
            {SEARCH_TABS.map((t) => (
              <button
                key={t.type}
                type="button"
                role="tab"
                aria-selected={t.type === type}
                onClick={() => go({ type: t.type })}
                className={cn("flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm", t.type === type ? "border-primary font-semibold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
              >
                {t.icon} {t.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-sm">
            {(type === "posts" || type === "comments" || type === "events") && (
              <select className={select} value={filters.spaceId ?? ""} onChange={(e) => set({ spaceId: e.target.value || undefined })} aria-label="空间">
                <option value="">全部空间</option>
                {postSpaces.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
            {type === "posts" && (
              <select className={select} value={filters.sort ?? "relevance"} onChange={(e) => set({ sort: e.target.value as Filters["sort"] })} aria-label="排序">
                <option value="relevance">最相关</option>
                <option value="latest">最新</option>
              </select>
            )}
            {(type === "posts" || type === "comments" || type === "lessons") && (
              <label className="flex items-center gap-1.5 text-muted-foreground">
                <input type="checkbox" checked={!!filters.semantic} onChange={(e) => set({ semantic: e.target.checked || undefined })} /> 包括意思相近的内容
              </label>
            )}
            {type === "members" && (
              <select className={select} value={filters.kind ?? ""} onChange={(e) => set({ kind: (e.target.value || undefined) as Filters["kind"] })} aria-label="成员类型">
                <option value="">全部成员</option>
                <option value="human">只看真人</option>
                <option value="agent">只看 Agent</option>
              </select>
            )}
            {type === "spaces" && (
              <select className={select} value={filters.spaceType ?? ""} onChange={(e) => set({ spaceType: (e.target.value || undefined) as Filters["spaceType"] })} aria-label="空间类型">
                <option value="">全部类型</option>
                <option value="posts">帖子空间</option>
                <option value="chat">聊天空间</option>
                <option value="events">活动空间</option>
                <option value="course">课程</option>
              </select>
            )}
            {type === "events" && (
              <select className={select} value={filters.when ?? ""} onChange={(e) => set({ when: (e.target.value || undefined) as Filters["when"] })} aria-label="时间">
                <option value="">全部时间</option>
                <option value="upcoming">即将开始</option>
                <option value="past">已结束</option>
              </select>
            )}
            {type === "lessons" && (
              <select className={select} value={filters.courseId ?? ""} onChange={(e) => set({ courseId: e.target.value || undefined })} aria-label="课程">
                <option value="">全部课程</option>
                {courses.data?.items.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
            {Object.values(filters).some(Boolean) && (
              <Button size="sm" variant="ghost" onClick={() => setFilters({})}>
                <X /> 清除筛选
              </Button>
            )}
          </div>

          {results.isLoading && <SkeletonList />}
          {results.error && <ErrorState error={results.error} onRetry={() => results.refetch()} />}
          {results.data && items.length === 0 && (
            <EmptyState
              icon={Search}
              title={`没有找到「${q}」的${SEARCH_TABS.find((t) => t.type === type)!.label}`}
              description="换个关键词，或者直接问知了。"
              action={
                <Button size="sm" variant="outline" onClick={() => ask.mutate({ q })} disabled={ask.isPending || q.length < 2}>
                  问知了
                </Button>
              }
            />
          )}
          <div className="-mx-3 space-y-0.5">
            {items.map((hit) => (
              <HitRow key={`${hit.type}:${hit.id}`} hit={hit} q={q} />
            ))}
          </div>
          <LoadMore query={results} />
        </>
      )}
    </div>
  );
}
