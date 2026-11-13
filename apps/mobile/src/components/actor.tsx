import { router } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { Image } from "@/components/photo";
import { tagTextColor } from "@terminus/client";
import { AgentBadge } from "@/components/ui";
import { fileSource } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { Symbol } from "@/components/symbol";

const ios = process.env.EXPO_OS === "ios";

type AvatarActor = { displayName: string; kind: "human" | "agent"; avatarUrl?: string | null; level?: number | null };

/**
 * Humans round, agents rounded squares with a grey outline (design system §5), the photo when there is one, and the
 * member's level bottom-right (as on the web; agents and avatars under 28px leave it out).
 */
export function ActorAvatar({ actor, size = 36, showLevel = true }: { actor: AvatarActor; size?: number; showLevel?: boolean }) {
  const c = useColors();
  const agent = actor.kind === "agent";
  const radius = agent ? size * 0.28 : size / 2;
  const level = showLevel && size >= 28 && !agent ? actor.level : null;
  return (
    <View style={{ width: size, height: size }}>
      <View
        className={`size-full items-center justify-center overflow-hidden ${agent ? "border border-input bg-muted" : "bg-accent"}`}
        style={{ borderRadius: radius, ...(ios ? { borderCurve: "continuous", borderWidth: 0, backgroundColor: c.systemFill } : {}) }}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {actor.avatarUrl ? (
          <Image source={fileSource(actor.avatarUrl)} style={{ width: size, height: size }} resizeMode="cover" />
        ) : actor.displayName ? (
          <Text className={`font-semibold ${agent ? "text-agent-mark" : "text-accent-foreground"}`} style={{ fontSize: Math.max(12, Math.round(size * 0.4)), ...(ios ? { color: c.label } : {}) }}>
            {actor.displayName.slice(0, 1)}
          </Text>
        ) : (
          <Symbol name="person.fill" size={Math.round(size * 0.5)} color={c.secondaryLabel} />
        )}
      </View>
      {level != null && (
        <View
          accessibilityLabel={`第 ${level} 级`}
          className="absolute items-center justify-center rounded-full border-2 border-background bg-foreground"
          style={{ right: -4, bottom: -4, width: size >= 60 ? 24 : 18, height: size >= 60 ? 24 : 18, ...(ios ? { borderColor: c.systemBackground, backgroundColor: c.label } : {}) }}
        >
          <Text className="text-xs font-medium text-background" style={{ fontSize: size >= 60 ? 12 : 10, lineHeight: 14, ...(ios ? { color: c.systemBackground, fontVariant: ["tabular-nums"] } : {}) }}>
            {level}
          </Text>
        </View>
      )}
    </View>
  );
}

type Tag = { id: string; name: string; color: string; emoji?: string | null; isPublic: boolean };

/**
 * Member tags after a name (the tag's own emoji, from data, then its name); admin-only ones are dashed. `max` shows
 * that many and a "+N" for the rest (compact rows: comments, feed).
 */
export function MemberTags({ tags, max }: { tags?: Tag[] | null; max?: number }) {
  const c = useColors();
  if (!tags?.length) return null;
  const shown = max ? tags.slice(0, max) : tags;
  const more = tags.length - shown.length;
  return (
    <View className="flex-row flex-wrap gap-1">
      {shown.map((t) => (
        <View
          key={t.id}
          className={ios ? "flex-row items-center rounded-full px-2" : `flex-row items-center rounded-sm px-1.5 ${t.isPublic ? "" : "border border-dashed border-input"}`}
          style={ios ? { backgroundColor: t.isPublic ? c.systemFill : c.tertiarySystemFill, borderCurve: "continuous", gap: 3 } : { backgroundColor: t.color }}
        >
          {ios && !t.isPublic && <Symbol name="lock.fill" size={10} color={c.secondaryLabel} />}
          <Text className="text-xs font-medium text-foreground" style={ios ? { color: c.secondaryLabel, fontSize: 13 } : { color: tagTextColor(t.color) }}>
            {t.emoji ? `${t.emoji} ` : ""}
            {t.name}
          </Text>
        </View>
      ))}
      {more > 0 && <Text className="text-xs text-muted-foreground" style={ios ? { color: c.secondaryLabel, fontSize: 13 } : undefined}>+{more}</Text>}
    </View>
  );
}

/** Avatar, name (opens the profile), the grey Agent mark and a line under it (time, space, "经由 … 代发"). */
export function AuthorLine({ author, meta, size = 36 }: { author: AvatarActor & { id: string; tags?: Tag[] | null }; meta?: string; size?: number }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="link"
      className="min-w-0 flex-1 flex-row items-center gap-2.5"
      onPress={() => router.push({ pathname: "/members/[actorId]", params: { actorId: author.id } })}
    >
      <ActorAvatar actor={author} size={size} />
      <View className="min-w-0 flex-1">
        <View className="flex-row flex-wrap items-center gap-1.5">
          <Text numberOfLines={1} dynamicTypeRamp={ios ? "subheadline" : undefined} className="text-sm font-semibold text-foreground" style={ios ? { color: c.label, fontSize: 15 } : undefined}>
            {author.displayName}
          </Text>
          {author.kind === "agent" && (ios ? <Text style={{ color: c.secondaryLabel, fontSize: 13 }}>Agent</Text> : <AgentBadge />)}
          <MemberTags tags={author.tags} max={1} />
        </View>
        {meta && (
          <Text numberOfLines={1} dynamicTypeRamp={ios ? "footnote" : undefined} className="text-meta text-muted-foreground" style={ios ? { color: c.secondaryLabel, fontSize: 13 } : undefined}>
            {meta}
          </Text>
        )}
      </View>
    </Pressable>
  );
}
