import { Trans, useLingui } from "@lingui/react/macro";
import { flatSearchPages, searchPageOptions } from "@terminus/client";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { type NativeScrollEvent, type NativeSyntheticEvent, Pressable, ScrollView, Text, View } from "react-native";
import type { SearchBarCommands } from "react-native-screens";
import { orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import type { SearchHit } from "@/lib/types";
import { ActorAvatar } from "@/components/actor";
import { PRESSED_OPACITY, RADIUS } from "@/lib/style";
import { Cell, EmojiTile, GroupLabel, InsetGroup } from "@/components/inset-grouped";
import { LoadMoreRow } from "@/components/list-footer";
import { Segmented } from "@/components/screen-controls";
import { Citations, HitRow, hitHref, ONLY_VISIBLE, SEARCH_TABS, type SearchType } from "@/components/search";
import { Symbol } from "@/components/symbol";
import { MaterialSearchBar } from "@/components/material-search-bar";
import { Chip, ChipRow, EmptyState, ErrorState, SkeletonRows } from "@/components/ui";
import { useScrollBottomInset } from "@/components/community-hub";
import { pageError } from "@/lib/screen-state";

const ios = process.env.EXPO_OS === "ios";
const android = process.env.EXPO_OS === "android";
type Filters = { sort?: "relevance" | "latest"; kind?: "human" | "agent"; when?: "upcoming" | "past" };

/** How the types are listed under "All": people first, then what they wrote and what there is to go to. */
const ORDER: SearchType[] = ["members", "posts", "comments", "lessons", "events", "messages", "spaces"];

/**
 * Search tab (design v0.4 §9 §10): one box that looks everywhere, by words and by meaning. A few of each type, then one
 * type in full with its filters. "Ask AI" for a question (answers cite only what the member can see). Only content the
 * member could open is shown.
 */
export default function Search() {
  const { t } = useLingui();
  const c = useColors();
  const bottomInset = useScrollBottomInset({ tabBar: true });
  const queryClient = useQueryClient();
  const bar = useRef<SearchBarCommands>(null);
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [type, setType] = useState<SearchType | "all">("all");
  const [filters, setFilters] = useState<Filters>({});
  const ask = useMutation(orpc.search.ask.mutationOptions());
  const recent = useQuery(orpc.search.recent.queryOptions());
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  const clear = useMutation(orpc.search.clearRecent.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.search.recent.key() }) }));
  // Typing searches by itself after a pause; only a submitted or recent term is remembered.
  const [typed, setTyped] = useState<string | undefined>(undefined);
  const record = q !== typed;
  // A few of each type: the results under "All", and which types have any.
  const overview = useQuery({ ...orpc.search.query.queryOptions({ input: { q, type: "all", limit: 3, semantic: true, record } }), enabled: q.length > 0 });
  const one = useInfiniteQuery({
    ...orpc.search.query.infiniteOptions({ input: (cursor) => ({ q, type: type === "all" ? "posts" : type, limit: 20, semantic: true, cursor, ...filters }), ...searchPageOptions, select: flatSearchPages }),
    enabled: q.length > 0 && type !== "all",
  });
  const results = type === "all" ? overview : one;
  const groups = ORDER.flatMap((each) => overview.data?.groups.find((g) => g.type === each && g.items.length > 0) ?? []);
  const items = one.data?.items ?? [];
  const nothing = type === "all" ? !!overview.data && groups.length === 0 : !!one.data && items.length === 0;
  const reset = () => {
    setType("all");
    setFilters({});
    ask.reset();
  };
  useEffect(() => {
    const next = text.trim();
    if (next === q) return;
    const timer = setTimeout(() => {
      setTyped(next || undefined);
      setQ(next);
      reset();
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, q]);
  useEffect(() => {
    if (overview.isSuccess) queryClient.invalidateQueries({ queryKey: orpc.search.recent.key() });
  }, [overview.isSuccess, q, queryClient]);
  // The screen scrolls as a whole, so "near the end" comes from the scroll position.
  const onScroll = ({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const nearEnd = e.contentOffset.y + e.layoutMeasurement.height > e.contentSize.height - 600;
    if (type !== "all" && nearEnd && one.hasNextPage && !one.isFetchingNextPage && !one.isFetchNextPageError) void one.fetchNextPage();
  };
  const go = (query: string) => {
    if (query !== text) bar.current?.setText(query);
    setTyped(undefined);
    setText(query);
    setQ(query);
    reset();
  };
  // A link to a search (`/search?q=…`, as the web app has it) opens with its answer.
  const linked = useLocalSearchParams<{ q?: string }>().q;
  const [followed, setFollowed] = useState<string>();
  if (linked !== followed) {
    setFollowed(linked);
    if (linked) {
      setTyped(undefined);
      setText(linked);
      setQ(linked);
      reset();
    }
  }
  useEffect(() => {
    if (linked) bar.current?.setText(linked);
  }, [linked]);
  // A new tab starts with its own filters.
  const chooseType = (next: SearchType | "all") => {
    setType(next);
    setFilters({});
  };
  const set = (patch: Filters) => setFilters((f) => ({ ...f, ...patch }));
  const label = (each: SearchType) => SEARCH_TABS.find((x) => x.type === each)!.label;
  const askLabel = t`Ask AI: "${q}"`;
  const allLabel = t({ message: "All", comment: "Search every type" });
  // Chips come with results, and only for the types that have some.
  const chips = groups.length > 0 ? [{ key: "all" as const, label: allLabel }, ...groups.map((g) => ({ key: g.type, label: label(g.type) }))] : [];
  const recents = recent.data?.items ?? [];
  // With nothing searched yet: what you searched before, else where you already are.
  const mine = recents.length ? [] : (spaces.data?.spaces.filter((s) => s.isMember).slice(0, 3) ?? []);
  const openSpace = (s: { id: string; type: string }) =>
    s.type === "course" ? router.push({ pathname: "/courses/[courseId]", params: { courseId: s.id } }) : router.push({ pathname: "/spaces/[spaceId]", params: { spaceId: s.id } });
  const searchBar = (
    <Stack.SearchBar
      ref={bar}
      placeholder={t`Search`}
      cancelButtonText={t`Cancel`}
      hideWhenScrolling={false}
      onChangeText={(e) => {
        setText(e.nativeEvent.text);
      }}
      onSearchButtonPress={(e) => e.nativeEvent.text.trim() && go(e.nativeEvent.text.trim())}
      onCancelButtonPress={() => (setText(""), setQ(""))}
    />
  );
  const emptyResults = nothing && (
    <EmptyState
      icon={ios ? "magnifyingglass" : undefined}
      title={t`Nothing found for "${q}"`}
      description={t`Try different keywords, or ask AI directly.`}
    />
  );
  const L = {
    relevance: t`Most relevant`,
    latest: t({ message: "Latest", context: "search sort" }),
    allMembers: t`All members`,
    human: t`People only`,
    agent: t`Agents only`,
    allTime: t`Any time`,
    upcoming: t`Upcoming`,
    past: t({ message: "Ended", context: "event time filter" }),
  };
  const exclusive =
    type === "posts"
      ? { options: [["relevance", L.relevance], ["latest", L.latest]] as [string, string][], value: filters.sort ?? "relevance", onChange: (v: string) => set({ sort: v as Filters["sort"] }) }
      : type === "members"
        ? { options: [["all", L.allMembers], ["human", L.human], ["agent", L.agent]] as [string, string][], value: filters.kind ?? "all", onChange: (v: string) => set({ kind: v === "all" ? undefined : (v as Filters["kind"]) }) }
        : type === "events"
          ? { options: [["all", L.allTime], ["upcoming", L.upcoming], ["past", L.past]] as [string, string][], value: filters.when ?? "all", onChange: (v: string) => set({ when: v === "all" ? undefined : (v as Filters["when"]) }) }
          : null;

  /** Three faces in a row: finding a person is the most common search. */
  const people = (hits: SearchHit[]) => (
    <View style={{ flexDirection: "row", gap: 8, paddingVertical: 12, paddingHorizontal: 8 }}>
      {hits.map((hit) => (
        <Pressable key={hit.id} accessibilityRole="link" accessibilityLabel={hit.title} onPress={() => router.push(hitHref(hit))} style={({ pressed }) => ({ flex: 1, alignItems: "center", gap: 6, opacity: pressed ? PRESSED_OPACITY : 1 })}>
          {hit.actor ? <ActorAvatar actor={hit.actor} size={52} /> : <Symbol name="person.crop.circle" size={52} color={c.secondaryLabel} />}
          <Text numberOfLines={2} style={{ textAlign: "center", fontSize: 13, color: c.label }}>
            {hit.title}
          </Text>
        </Pressable>
      ))}
      {/* Fewer than three keep their width. */}
      {Array.from({ length: Math.max(0, 3 - hits.length) }, (_, i) => (
        <View key={i} style={{ flex: 1 }} />
      ))}
    </View>
  );
  const seeAll = (each: SearchType) => (
    <Pressable accessibilityRole="button" accessibilityLabel={`${t`See all`}, ${label(each)}`} hitSlop={8} onPress={() => chooseType(each)} style={{ minHeight: 44, justifyContent: "center" }}>
      <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.tint }}>
        {t`See all`}
      </Text>
    </Pressable>
  );
  // The overview asks for three of each: more than that exist when there is a next page.
  const rows = (hits: SearchHit[]) => hits.map((hit, i) => <HitRow key={`${hit.type}:${hit.id}`} hit={hit} q={q} separator={i < hits.length - 1} />);
  const body = (
    <>
      {chips.length > 0 && (
        <View style={ios ? { paddingHorizontal: 16 } : undefined}>
          <ChipRow>
            {chips.map((x) => (
              <Chip key={x.key} label={x.label} selected={x.key === type} onPress={() => chooseType(x.key)} />
            ))}
          </ChipRow>
        </View>
      )}
      {exclusive && (
        <View style={ios ? { paddingHorizontal: 16 } : undefined}>
          <Segmented options={exclusive.options} value={exclusive.value} onChange={exclusive.onChange} />
        </View>
      )}
      {results.isPending && <SkeletonRows of={results} />}
      {pageError(results) && <ErrorState error={results.error} onRetry={() => results.refetch()} />}
      {emptyResults}
      {type === "all"
        ? groups.map((group) => (
            <View key={group.type} style={{ gap: 4 }}>
              <GroupLabel right={group.nextCursor ? seeAll(group.type) : undefined}>{label(group.type)}</GroupLabel>
              {ios ? <InsetGroup>{group.type === "members" ? people(group.items) : rows(group.items)}</InsetGroup> : group.type === "members" ? people(group.items) : <View className="-mx-3">{rows(group.items)}</View>}
            </View>
          ))
        : items.length > 0 &&
          (ios ? <InsetGroup title={label(type)}>{rows(items)}</InsetGroup> : <View className="-mx-3">{rows(items)}</View>)}
      {type !== "all" && <LoadMoreRow query={one} label={t`Load more`} />}
      {/* Asking comes after the results, not in front of them. */}
      {q.length >= 2 &&
        (ask.data || ask.isPending ? (
          <AnswerBlock answer={ask.data} pending={ask.isPending} question={q} />
        ) : ios ? (
          <InsetGroup>
            <Cell leading={<Symbol name="sparkles" size={20} color={c.secondaryLabel} />} inset={48} title={askLabel} chevron separator={false} onPress={() => (haptics.light(), ask.mutate({ q }))} />
          </InsetGroup>
        ) : (
          <Pressable accessibilityRole="button" onPress={() => ask.mutate({ q })} className="flex-row items-center gap-2 rounded-xl border border-dashed border-input px-4 py-3">
            <View className="size-6 items-center justify-center rounded-[7px] bg-foreground">
              <Symbol name="sparkles" size={14} color={c.systemBackground} />
            </View>
            <Text className="flex-1 text-sm text-foreground">{askLabel}</Text>
          </Pressable>
        ))}
      {ask.error && (
        <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed, paddingHorizontal: ios ? 32 : 0 }}>
          {ask.error.message}
        </Text>
      )}
    </>
  );
  const start = recents.length ? (
    <View style={{ gap: 6 }}>
      <GroupLabel
        right={
          <Pressable accessibilityRole="button" hitSlop={8} onPress={() => (haptics.selection(), clear.mutate({}))} style={{ minHeight: 44, justifyContent: "center" }}>
            <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
              <Trans>Clear</Trans>
            </Text>
          </Pressable>
        }
      >
        {t`Recent searches`}
      </GroupLabel>
      {ios ? (
        <InsetGroup>
          {recents.map((r, i) => (
            <Cell key={r.query} leading={<Symbol name="clock" size={18} color={c.secondaryLabel} />} inset={46} title={r.query} separator={i < recents.length - 1} onPress={() => go(r.query)} />
          ))}
        </InsetGroup>
      ) : (
        recents.map((r) => (
          <Pressable key={r.query} accessibilityRole="button" onPress={() => go(r.query)} className="min-h-11 flex-row items-center gap-2 rounded-lg px-2 active:bg-muted">
            <Symbol name="clock" size={16} color={c.secondaryLabel} />
            <Text className="text-body text-foreground">{r.query}</Text>
          </Pressable>
        ))
      )}
    </View>
  ) : mine.length ? (
    <View style={{ gap: 6 }}>
      <GroupLabel>{t`Your spaces`}</GroupLabel>
      <InsetGroup>
        {mine.map((s, i) => (
          <Cell
            key={s.id}
            leading={s.emoji ? <EmojiTile emoji={s.emoji} size={30} /> : <Symbol name="number" size={20} color={c.secondaryLabel} />}
            inset={56}
            title={s.name}
            chevron
            separator={i < mine.length - 1}
            onPress={() => openSpace(s)}
          />
        ))}
      </InsetGroup>
    </View>
  ) : null;

  if (ios) {
    return (
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        style={{ flex: 1, backgroundColor: c.systemBackground }}
        contentContainerStyle={{ gap: 20, paddingTop: 8, paddingBottom: bottomInset }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        onScroll={onScroll}
        scrollEventThrottle={100}
      >
        {searchBar}
        {q ? body : start}
      </ScrollView>
    );
  }
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" className="flex-1 bg-background" contentContainerStyle={{ gap: 16, padding: 16, paddingBottom: bottomInset }} keyboardShouldPersistTaps="handled" onScroll={onScroll} scrollEventThrottle={100}>
      {android ? <MaterialSearchBar value={text} onChangeText={setText} onSubmit={(v) => v.trim() && go(v.trim())} placeholder={t`Search`} /> : searchBar}
      {q ? body : start}
    </ScrollView>
  );
}

type Answer = { answer: string | null; citations: Parameters<typeof Citations>[0]["citations"] };

/** The "Ask AI" answer: the answer (with a language model) and its numbered sources, the fixed note, and "Keep asking". */
function AnswerBlock({ answer, pending, question }: { answer: Answer | undefined; pending: boolean; question: string }) {
  const { t } = useLingui();
  const c = useColors();
  const more = () => router.push({ pathname: "/assistant", params: { q: question } });
  const fallback = answer?.citations.length ? t`Here's the most relevant content in the community:` : t`Nothing relevant found in the community yet.`;
  if (ios) {
    if (pending) return <View accessibilityLabel={t`The AI assistant is looking…`} style={{ height: 96, marginHorizontal: 16, borderRadius: RADIUS.container, borderCurve: "continuous", backgroundColor: c.secondarySystemGroupedBackground }} />;
    if (!answer) return null;
    return (
      <View style={{ gap: 12, marginHorizontal: 16, padding: 16, borderRadius: RADIUS.container, borderCurve: "continuous", backgroundColor: c.secondarySystemGroupedBackground }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Symbol name="sparkles" size={18} color={c.label} />
          <Text dynamicTypeRamp="headline" style={{ fontSize: 17, fontWeight: "600", color: c.label }}>
            <Trans>AI assistant</Trans>
          </Text>
        </View>
        {answer.answer ? (
          <Text selectable dynamicTypeRamp="body" style={{ fontSize: 17, lineHeight: 24, color: c.label }}>
            {answer.answer}
          </Text>
        ) : (
          <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
            {fallback}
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
          <Pressable accessibilityRole="link" hitSlop={8} onPress={more} style={{ flexShrink: 0, minHeight: 44, flexDirection: "row", alignItems: "center", gap: 2 }}>
            <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.tint }}>
              <Trans>Keep asking</Trans>
            </Text>
            <Symbol name="chevron.right" size={12} weight="semibold" color={c.tint} />
          </Pressable>
        </View>
      </View>
    );
  }
  if (pending) return <View accessibilityLabel={t`The AI assistant is looking…`} className="h-24 rounded-xl bg-muted" />;
  if (!answer) return null;
  return (
    <View className="gap-3 rounded-xl border border-border bg-sidebar p-4">
      <View className="flex-row items-center gap-2">
        <View className="size-6 items-center justify-center rounded-md border border-input bg-muted">
          <Symbol name="sparkles" size={14} color={c.label} />
        </View>
        <Text className="text-sm font-medium text-foreground">
          <Trans>AI assistant</Trans>
        </Text>
      </View>
      {answer.answer ? <Text className="text-body text-foreground">{answer.answer}</Text> : <Text className="text-sm text-muted-foreground">{fallback}</Text>}
      <Citations citations={answer.citations} snippets />
      <View className="flex-row items-center justify-between gap-2">
        <View className="shrink flex-row items-center gap-1">
          <Symbol name="checkmark.shield" size={12} color={c.secondaryLabel} />
          <Text className="shrink text-xs text-muted-foreground">{ONLY_VISIBLE}</Text>
        </View>
        <Pressable accessibilityRole="link" onPress={more} className="shrink-0 flex-row items-center gap-0.5">
          <Text className="text-sm text-accent-foreground">
            <Trans>Keep asking</Trans>
          </Text>
          <Symbol name="chevron.right" size={12} color={c.tint} />
        </Pressable>
      </View>
    </View>
  );
}
