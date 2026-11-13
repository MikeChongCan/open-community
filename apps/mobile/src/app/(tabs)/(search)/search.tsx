import { flatSearchPages, searchPageOptions } from "@terminus/client";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { type NativeScrollEvent, type NativeSyntheticEvent, Pressable, ScrollView, Switch, Text, View } from "react-native";
import type { SearchBarCommands } from "react-native-screens";
import { orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { Cell, GroupLabel, InsetGroup } from "@/components/inset-grouped";
import { LoadMoreRow } from "@/components/list-footer";
import { Segmented } from "@/components/screen-controls";
import { Citations, HitRow, ONLY_VISIBLE, SEARCH_TABS, type SearchType } from "@/components/search";
import { Symbol } from "@/components/symbol";
import { MaterialSearchBar } from "@/components/material-search-bar";
import { Button, Chip, ChipRow, EmptyState, ErrorState, SkeletonRows } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";
const android = process.env.EXPO_OS === "android";
type Filters = { sort?: "relevance" | "latest"; semantic?: boolean; kind?: "human" | "agent"; when?: "upcoming" | "past" };

/**
 * 搜索 Tab (design v0.4 §9 §10): one box, a tab per type with its filters, "问知了" for the question (answers cite
 * only what the member can see), and the last five searches. Only content the member could open is shown.
 */
export default function Search() {
  const c = useColors();
  const queryClient = useQueryClient();
  const bar = useRef<SearchBarCommands>(null);
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [type, setType] = useState<SearchType>("posts");
  const [filters, setFilters] = useState<Filters>({});
  useEffect(() => setFilters({}), [type]);
  const ask = useMutation(orpc.search.ask.mutationOptions());
  const recent = useQuery(orpc.search.recent.queryOptions());
  const clear = useMutation(orpc.search.clearRecent.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.search.recent.key() }) }));
  // Typing searches by itself after a pause; only a submitted or recent term is remembered.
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
      setQ(next);
      ask.reset();
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, q]);
  useEffect(() => {
    if (results.isSuccess) queryClient.invalidateQueries({ queryKey: orpc.search.recent.key() });
  }, [results.isSuccess, q, queryClient]);
  const items = results.data?.items ?? [];
  // The screen scrolls as a whole, so "near the end" comes from the scroll position.
  const onScroll = ({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const nearEnd = e.contentOffset.y + e.layoutMeasurement.height > e.contentSize.height - 600;
    if (nearEnd && results.hasNextPage && !results.isFetchingNextPage && !results.isFetchNextPageError) void results.fetchNextPage();
  };
  const go = (query: string) => {
    if (query !== text) bar.current?.setText(query);
    typed.current = undefined;
    setText(query);
    setQ(query);
    ask.reset();
  };
  const set = (patch: Filters) => setFilters((f) => ({ ...f, ...patch }));
  const searchBar = (
    <Stack.SearchBar
      ref={bar}
      placeholder="搜索帖子、消息、成员、空间、活动、课时"
      cancelButtonText="取消"
      hideWhenScrolling={false}
      onChangeText={(e) => {
        setText(e.nativeEvent.text);
      }}
      onSearchButtonPress={(e) => e.nativeEvent.text.trim() && go(e.nativeEvent.text.trim())}
      onCancelButtonPress={() => (setText(""), setQ(""))}
    />
  );
  const emptyResults = results.data && items.length === 0 && (
    <EmptyState
      icon={ios ? "magnifyingglass" : undefined}
      title={`没有找到「${q}」的${SEARCH_TABS.find((t) => t.type === type)!.label}`}
      description="换个关键词，或者直接问知了。"
      action={q.length >= 2 ? { label: "问知了", onPress: () => router.push({ pathname: "/assistant", params: { q } }) } : undefined}
    />
  );

  if (ios) {
    const exclusive =
      type === "posts"
        ? { options: [["relevance", "最相关"], ["latest", "最新"]] as [string, string][], value: filters.sort ?? "relevance", onChange: (v: string) => set({ sort: v as Filters["sort"] }) }
        : type === "members"
          ? { options: [["all", "全部成员"], ["human", "只看真人"], ["agent", "只看 Agent"]] as [string, string][], value: filters.kind ?? "all", onChange: (v: string) => set({ kind: v === "all" ? undefined : (v as Filters["kind"]) }) }
          : type === "events"
            ? { options: [["all", "全部时间"], ["upcoming", "即将开始"], ["past", "已结束"]] as [string, string][], value: filters.when ?? "all", onChange: (v: string) => set({ when: v === "all" ? undefined : (v as Filters["when"]) }) }
            : null;
    const semantic = type === "posts" || type === "comments" || type === "lessons";
    return (
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        style={{ flex: 1, backgroundColor: c.systemGroupedBackground }}
        contentContainerStyle={{ gap: 20, paddingTop: 8, paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        onScroll={onScroll}
        scrollEventThrottle={100}
      >
        {searchBar}
        {!q && (
          <View style={{ gap: 6 }}>
            <GroupLabel
              right={
                !!recent.data?.items.length && (
                  <Pressable accessibilityRole="button" hitSlop={8} onPress={() => (haptics.selection(), clear.mutate({}))}>
                    <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.tint }}>
                      清除
                    </Text>
                  </Pressable>
                )
              }
            >
              最近搜索
            </GroupLabel>
            {recent.data?.items.length ? (
              <InsetGroup>
                {recent.data.items.map((r, i) => (
                  <Cell
                    key={r.query}
                    leading={<Symbol name="clock" size={18} color={c.secondaryLabel} />}
                    inset={46}
                    title={r.query}
                    separator={i < recent.data!.items.length - 1}
                    onPress={() => go(r.query)}
                  />
                ))}
              </InsetGroup>
            ) : (
              <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel, paddingHorizontal: 32 }}>
                还没有搜索记录。
              </Text>
            )}
          </View>
        )}
        {!!q && (
          <>
            {q.length >= 2 &&
              (ask.data || ask.isPending ? (
                <AnswerBlock answer={ask.data} pending={ask.isPending} question={q} />
              ) : (
                <InsetGroup>
                  <Cell
                    leading={<Symbol name="sparkles" size={20} color={c.tint} />}
                    inset={48}
                    title={`问知了：「${q}」`}
                    chevron
                    separator={false}
                    onPress={() => (haptics.light(), ask.mutate({ q }))}
                  />
                </InsetGroup>
              ))}
            {ask.error && (
              <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed, paddingHorizontal: 32 }}>
                {ask.error.message}
              </Text>
            )}
            <View style={{ paddingHorizontal: 16 }}>
              <ChipRow>
                {SEARCH_TABS.map((t) => (
                  <Chip key={t.type} label={t.label} selected={t.type === type} onPress={() => (haptics.selection(), setType(t.type))} />
                ))}
              </ChipRow>
            </View>
            {exclusive && (
              <View style={{ paddingHorizontal: 16 }}>
                <Segmented options={exclusive.options} value={exclusive.value} onChange={exclusive.onChange} />
              </View>
            )}
            {semantic && (
              <InsetGroup>
                <Cell
                  title="包括意思相近的内容"
                  separator={false}
                  trailing={<Switch value={!!filters.semantic} onValueChange={(v) => set({ semantic: v || undefined })} />}
                />
              </InsetGroup>
            )}
            {results.isLoading && <SkeletonRows />}
            {results.error && <ErrorState error={results.error} onRetry={() => results.refetch()} />}
            {emptyResults}
            {items.length > 0 && (
              <InsetGroup title={SEARCH_TABS.find((t) => t.type === type)!.label}>
                {items.map((hit, i) => (
                  <HitRow key={`${hit.type}:${hit.id}`} hit={hit} q={q} separator={i < items.length - 1} />
                ))}
              </InsetGroup>
            )}
            <LoadMoreRow query={results} label="加载更多" />
          </>
        )}
      </ScrollView>
    );
  }

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" className="flex-1 bg-background" contentContainerClassName="gap-4 p-4 pb-12" keyboardShouldPersistTaps="handled" onScroll={onScroll} scrollEventThrottle={100}>
      {/* Android: the Material 3 search bar at the top of the page; elsewhere the header search field. */}
      {android ? <MaterialSearchBar value={text} onChangeText={setText} onSubmit={(v) => v.trim() && go(v.trim())} /> : searchBar}
      {!q && (
        <View className="gap-1">
          <View className="flex-row items-center justify-between">
            <Text className="text-sm font-medium text-muted-foreground">最近搜索</Text>
            {!!recent.data?.items.length && <Button small variant="ghost" label="清除" onPress={() => clear.mutate({})} />}
          </View>
          {recent.data?.items.length ? (
            recent.data.items.map((r) => (
              <Pressable key={r.query} accessibilityRole="button" onPress={() => go(r.query)} className="min-h-11 flex-row items-center gap-2 rounded-lg px-2 active:bg-muted">
                <Symbol name="clock" size={16} color={c.secondaryLabel} />
                <Text className="text-body text-foreground">{r.query}</Text>
              </Pressable>
            ))
          ) : (
            <Text className="text-sm text-muted-foreground">还没有搜索记录。</Text>
          )}
        </View>
      )}
      {!!q && (
        <>
          {q.length >= 2 &&
            (ask.data || ask.isPending ? (
              <AnswerBlock answer={ask.data} pending={ask.isPending} question={q} />
            ) : (
              <Pressable accessibilityRole="button" onPress={() => ask.mutate({ q })} className="flex-row items-center gap-2 rounded-xl border border-dashed border-input px-4 py-3">
                <View className="size-6 items-center justify-center rounded-[7px] bg-foreground">
                  <Text className="text-xs font-semibold text-background">知</Text>
                </View>
                <Text className="flex-1 text-sm text-foreground">问知了：「{q}」</Text>
              </Pressable>
            ))}
          {ask.error && <Text className="text-sm text-destructive">{ask.error.message}</Text>}
          <ChipRow>
            {SEARCH_TABS.map((t) => (
              <Chip key={t.type} label={t.label} selected={t.type === type} onPress={() => setType(t.type)} />
            ))}
          </ChipRow>
          <ChipRow>
            {type === "posts" && (
              <>
                <Chip label="最相关" selected={(filters.sort ?? "relevance") === "relevance"} onPress={() => set({ sort: "relevance" })} />
                <Chip label="最新" selected={filters.sort === "latest"} onPress={() => set({ sort: "latest" })} />
              </>
            )}
            {(type === "posts" || type === "comments" || type === "lessons") && (
              <Chip label="包括意思相近的内容" selected={!!filters.semantic} onPress={() => set({ semantic: !filters.semantic || undefined })} />
            )}
            {type === "members" &&
              ([undefined, "human", "agent"] as const).map((k) => <Chip key={k ?? "all"} label={k === "human" ? "只看真人" : k === "agent" ? "只看 Agent" : "全部成员"} selected={filters.kind === k} onPress={() => set({ kind: k })} />)}
            {type === "events" &&
              ([undefined, "upcoming", "past"] as const).map((w) => <Chip key={w ?? "all"} label={w === "upcoming" ? "即将开始" : w === "past" ? "已结束" : "全部时间"} selected={filters.when === w} onPress={() => set({ when: w })} />)}
          </ChipRow>
          {results.isLoading && <SkeletonRows />}
          {results.error && <ErrorState error={results.error} onRetry={() => results.refetch()} />}
          {emptyResults}
          <View className="-mx-3">
            {items.map((hit) => (
              <HitRow key={`${hit.type}:${hit.id}`} hit={hit} q={q} />
            ))}
          </View>
          <LoadMoreRow query={results} label="加载更多" />
        </>
      )}
    </ScrollView>
  );
}

type Answer = { answer: string | null; citations: Parameters<typeof Citations>[0]["citations"] };

/** The "问知了" answer: the answer (with a language model) and its numbered sources, the fixed note, and "继续问". */
function AnswerBlock({ answer, pending, question }: { answer: Answer | undefined; pending: boolean; question: string }) {
  const c = useColors();
  const more = () => router.push({ pathname: "/assistant", params: { q: question } });
  if (ios) {
    if (pending) return <View accessibilityLabel="知了正在查找" style={{ height: 96, marginHorizontal: 16, borderRadius: 12, borderCurve: "continuous", backgroundColor: c.secondarySystemGroupedBackground }} />;
    if (!answer) return null;
    return (
      <View style={{ gap: 12, marginHorizontal: 16, padding: 16, borderRadius: 12, borderCurve: "continuous", backgroundColor: c.secondarySystemGroupedBackground }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Symbol name="sparkles" size={18} color={c.tint} />
          <Text dynamicTypeRamp="headline" style={{ fontSize: 17, fontWeight: "600", color: c.label }}>
            知了
          </Text>
        </View>
        {answer.answer ? (
          <Text selectable dynamicTypeRamp="body" style={{ fontSize: 17, lineHeight: 24, color: c.label }}>
            {answer.answer}
          </Text>
        ) : (
          <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
            {answer.citations.length ? "下面是社区里最相关的内容：" : "社区里还没有找到相关内容。"}
          </Text>
        )}
        <Citations citations={answer.citations} snippets />
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <View style={{ flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Symbol name="checkmark.shield" size={13} color={c.secondaryLabel} />
            <Text dynamicTypeRamp="footnote" style={{ flexShrink: 1, fontSize: 13, color: c.secondaryLabel }}>
              {ONLY_VISIBLE}
            </Text>
          </View>
          <Pressable accessibilityRole="link" hitSlop={8} onPress={more} style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.tint }}>
              继续问
            </Text>
            <Symbol name="chevron.right" size={12} weight="semibold" color={c.tint} />
          </Pressable>
        </View>
      </View>
    );
  }
  if (pending) return <View accessibilityLabel="知了正在查找" className="h-24 rounded-2xl bg-muted" />;
  if (!answer) return null;
  return (
    <View className="gap-3 rounded-xl border border-border bg-sidebar p-4">
      <View className="flex-row items-center gap-2">
        <View className="size-6 items-center justify-center rounded-[7px] border border-input bg-muted">
          <Text className="text-xs text-foreground">知</Text>
        </View>
        <Text className="text-sm font-medium text-foreground">知了</Text>
      </View>
      {answer.answer ? (
        <Text className="text-body text-foreground">{answer.answer}</Text>
      ) : (
        <Text className="text-sm text-muted-foreground">{answer.citations.length ? "下面是社区里最相关的内容：" : "社区里还没有找到相关内容。"}</Text>
      )}
      <Citations citations={answer.citations} snippets />
      <View className="flex-row items-center justify-between gap-2">
        <View className="shrink flex-row items-center gap-1">
          <Symbol name="checkmark.shield" size={12} color={c.secondaryLabel} />
          <Text className="shrink text-xs text-muted-foreground">{ONLY_VISIBLE}</Text>
        </View>
        <Pressable accessibilityRole="link" onPress={more} className="flex-row items-center gap-0.5">
          <Text className="text-sm text-accent-foreground">继续问</Text>
          <Symbol name="chevron.right" size={12} color={c.tint} />
        </Pressable>
      </View>
    </View>
  );
}
