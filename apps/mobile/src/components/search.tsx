import { Badge } from "@/components/ui";
import { formatTime, highlightParts } from "@terminus/client";
import { router, type Href } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useColors } from "@/lib/colors";
import type { SearchHit } from "@/lib/types";
import { RADIUS } from "@/lib/style";
import { ActorAvatar } from "@/components/actor";
import { Symbol } from "@/components/symbol";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

const ios = process.env.EXPO_OS === "ios";

export type SearchType = SearchHit["type"];
/** The search tabs; `icon` is the SF Symbol of a hit of that type (Ionicons off iOS, through Symbol). */
export const SEARCH_TABS: { type: SearchType; readonly label: string; icon: string }[] = [
  { type: "posts", get label() { return t`Posts`; }, icon: "doc.text" },
  { type: "comments", get label() { return t`Comments`; }, icon: "bubble.left" },
  { type: "messages", get label() { return t`Messages`; }, icon: "bubble.left.and.bubble.right" },
  { type: "members", get label() { return t`Members`; }, icon: "person" },
  { type: "spaces", get label() { return t`Spaces`; }, icon: "square.grid.2x2" },
  { type: "events", get label() { return t`Events`; }, icon: "calendar" },
  { type: "lessons", get label() { return t`Lessons`; }, icon: "book" },
];

/** The fixed line under every answer (design v0.4 §5 rule 8). */
export const ONLY_VISIBLE = <Trans>Based only on content you can see</Trans>;

/** Where a hit (or a citation) opens. */
export function hitHref(hit: Pick<SearchHit, "type" | "id" | "postId"> & { spaceId?: string | null; roomId?: string | null }): Href {
  switch (hit.type) {
    case "posts":
      return { pathname: "/posts/[postId]", params: { postId: hit.postId ?? hit.id } };
    case "comments":
      return { pathname: "/posts/[postId]", params: hit.postId ? { postId: hit.postId, comment: hit.id } : { postId: hit.id } };
    case "messages":
      // A chat space's conversation lives in the space; a DM opens as itself.
      return hit.spaceId ? { pathname: "/spaces/[spaceId]", params: { spaceId: hit.spaceId } } : { pathname: "/messages/[roomId]", params: { roomId: hit.roomId ?? "" } };
    case "events":
      return { pathname: "/events/[eventId]", params: { eventId: hit.id } };
    case "lessons":
      return { pathname: "/lessons/[lessonId]", params: { lessonId: hit.id } };
    case "members":
      return { pathname: "/members/[actorId]", params: { actorId: hit.id } };
    case "spaces":
      return { pathname: "/spaces/[spaceId]", params: { spaceId: hit.id } };
  }
}

const ICONS = Object.fromEntries(SEARCH_TABS.map((tab) => [tab.type, tab.icon])) as Record<SearchType, string>;

/** `children` (plain text) with the words of the search `q` marked; a plain string without a query. */
function Marked({ children, q }: { children: string; q?: string }) {
  const c = useColors();
  if (!q) return children;
  return highlightParts(children, q).map((part, i) =>
    part.hit ? (
      <Text key={i} style={{ fontWeight: "700", color: ios ? c.label : undefined, backgroundColor: c.tertiarySystemFill }} className={ios ? undefined : "text-foreground"}>
        {part.text}
      </Text>
    ) : (
      part.text
    ),
  );
}

/**
 * One result: the person (or the type's icon), title, where it is, and the matching text. iOS: a grouped cell (in a
 * rounded group; `separator={false}` on the last one).
 */
export function HitRow({ hit, q, separator = true }: { hit: SearchHit; q?: string; separator?: boolean }) {
  const c = useColors();
  const where = [hit.spaceName, hit.courseName && hit.courseName !== hit.spaceName ? hit.courseName : null].filter(Boolean).join(" · ");
  const line = [
    hit.type === "posts" || hit.type === "comments" || hit.type === "messages" ? hit.actor?.displayName : null,
    where,
    hit.startsAt ? formatTime(new Date(hit.startsAt)) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  // Who wrote it (or who it is) comes first; without one (hidden authors, events, lessons) the type's symbol.
  const avatar = hit.actor && hit.type !== "spaces";
  const tags = (
    <>
      {hit.visibility === "private" && !hit.isMember && <Badge>{t`Private`}</Badge>}
      {hit.semantic && <Badge>{t({ message: "Related", comment: "Tag on a search result found by meaning, not by its words" })}</Badge>}
    </>
  );
  if (ios) {
    return (
      <Pressable
        accessibilityRole="link"
        onPress={() => router.push(hitHref(hit))}
        style={({ pressed }) => ({ flexDirection: "row", gap: 12, paddingLeft: 16, paddingRight: 14, paddingVertical: 11, backgroundColor: pressed ? c.systemFill : c.secondarySystemGroupedBackground })}
      >
        <View style={{ width: 32, alignItems: "center", paddingTop: 1 }}>
          {avatar ? <ActorAvatar actor={hit.actor!} size={32} /> : <Symbol name={ICONS[hit.type]} size={20} color={c.secondaryLabel} />}
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text numberOfLines={1} dynamicTypeRamp="headline" style={{ flexShrink: 1, fontSize: 17, fontWeight: "600", color: c.label }}>
              <Marked q={q}>{hit.title}</Marked>
            </Text>
            {tags}
          </View>
          {hit.snippet && (
            <Text numberOfLines={2} dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
              <Marked q={q}>{hit.snippet}</Marked>
            </Text>
          )}
          {!!line && (
            <Text numberOfLines={1} dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>
              {line}
            </Text>
          )}
        </View>
        {separator && <View style={{ position: "absolute", right: 0, bottom: 0, left: 60, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />}
      </Pressable>
    );
  }
  return (
    <Pressable accessibilityRole="link" onPress={() => router.push(hitHref(hit))} className="flex-row gap-3 rounded-xl px-3 py-2.5 active:bg-muted">
      <View className="mt-0.5 w-8 items-center">{avatar ? <ActorAvatar actor={hit.actor!} size={32} /> : <Symbol name={ICONS[hit.type]} size={18} color={c.secondaryLabel} />}</View>
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-center gap-2">
          <Text numberOfLines={1} className="shrink text-sm font-medium text-foreground">
            <Marked q={q}>{hit.title}</Marked>
          </Text>
          {tags}
        </View>
        {hit.snippet && (
          <Text numberOfLines={2} className="text-meta text-muted-foreground">
            <Marked q={q}>{hit.snippet}</Marked>
          </Text>
        )}
        {!!line && <Text className="text-xs text-muted-foreground">{line}</Text>}
      </View>
    </Pressable>
  );
}

type Citation = { n: number; type: SearchType; id: string; postId?: string | null; title: string; spaceName?: string | null; snippet?: string | null };

/** Numbered sources under an answer, each opening what it cites. */
export function Citations({ citations, snippets = false }: { citations: Citation[]; snippets?: boolean }) {
  const c = useColors();
  if (citations.length === 0) return null;
  return (
    <View className="gap-1">
      {citations.map((ci) => (
        <Pressable
          key={`${ci.type}:${ci.id}`}
          accessibilityRole="link"
          onPress={() => router.push(hitHref({ ...ci, postId: ci.postId ?? null }))}
          className={ios ? undefined : "flex-row gap-2 rounded-lg px-2 py-1.5 active:bg-muted"}
          style={ios ? ({ pressed }) => ({ flexDirection: "row", gap: 8, paddingHorizontal: 8, paddingVertical: 6, borderRadius: RADIUS.control, borderCurve: "continuous", backgroundColor: pressed ? c.systemFill : undefined }) : undefined}
        >
          <Text className="text-meta text-muted-foreground" style={ios ? { fontSize: 15, color: c.tint, fontVariant: ["tabular-nums"] } : undefined}>
            [{ci.n}]
          </Text>
          <View className="min-w-0 flex-1">
            <Text className="text-meta text-foreground" style={ios ? { fontSize: 15, color: c.label } : undefined}>
              <Text className="font-medium" style={ios ? { fontWeight: "600" } : undefined}>
                {ci.title}
              </Text>
              {ci.spaceName && (
                <Text className="text-muted-foreground" style={ios ? { color: c.secondaryLabel } : undefined}>
                  {" "}
                  · {ci.spaceName}
                </Text>
              )}
            </Text>
            {snippets && ci.snippet && (
              <Text numberOfLines={2} className="text-meta text-muted-foreground" style={ios ? { fontSize: 13, color: c.secondaryLabel } : undefined}>
                {ci.snippet}
              </Text>
            )}
          </View>
        </Pressable>
      ))}
    </View>
  );
}
