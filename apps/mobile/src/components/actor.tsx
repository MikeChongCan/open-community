import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { router } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { useCSSVariable, useUniwind } from "uniwind";
import { Image } from "@/components/photo";
import { avatarFill, avatarInitials, tagColors } from "@terminus/client";
import { AgentBadge, Badge } from "@/components/ui";
import { fileSource } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { PRESSED_OPACITY, RADIUS } from "@/lib/style";
import { Symbol } from "@/components/symbol";
const ios = process.env.EXPO_OS === "ios";

type AvatarActor = { displayName: string; kind: "human" | "agent"; avatarUrl?: string | null; level?: number | null };

/**
 * Humans are round with white initials on the name's colour; agents are rounded squares in the muted fill with a grey
 * outline and one character (design system §5). The photo when there is one. Corner marks never overlap: a member's
 * level sits bottom-right, the "via agent" mark bottom-left. Avatars under 28px leave both out.
 */
export function ActorAvatar({
  actor,
  size = 36,
  showLevel = false,
  viaAgent,
}: {
  actor: AvatarActor;
  size?: number;
  /** Only where rank is the subject: the profile, my own page and the leaderboard. */
  showLevel?: boolean;
  /** Posted through an agent: a small grey square at the bottom-left. */
  viaAgent?: { displayName: string } | null;
}) {
  const c = useColors();
  const { t } = useLingui();
  const agent = actor.kind === "agent";
  const marks = size >= 28;
  const level = showLevel && marks && !agent ? actor.level : null;
  const initials = agent ? (Array.from(actor.displayName.trim())[0] ?? "") : avatarInitials(actor.displayName);
  return (
    <View style={{ width: size, height: size }}>
      <View
        className={agent ? "border-input bg-muted" : undefined}
        style={[
          { width: size, height: size, alignItems: "center", justifyContent: "center", overflow: "hidden", borderCurve: "continuous" },
          agent ? { borderRadius: size * 0.28, borderWidth: 1.5 } : { borderRadius: size / 2, backgroundColor: actor.avatarUrl ? c.surfaceSecondary : avatarFill(actor.displayName) },
        ]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {actor.avatarUrl ? (
          <Image source={fileSource(actor.avatarUrl)} style={{ width: "100%", height: "100%" }} resizeMode="cover" />
        ) : initials ? (
          <Text allowFontScaling={false} className={agent ? "text-agent-mark" : undefined} style={[{ fontSize: Math.max(10, Math.round(size * 0.4)), fontWeight: "600" }, !agent && { color: "#FFFFFF" }]}>
            {initials}
          </Text>
        ) : (
          <Symbol name="person.fill" size={Math.round(size * 0.5)} color={agent ? c.secondaryLabel : "#FFFFFF"} />
        )}
      </View>
      {level != null && (
        // A mark on a picture: it grows with large text, up to twice, and never clips its number.
        <View
          accessible
          accessibilityLabel={t`Level ${level}`}
          className="absolute items-center justify-center rounded-full border-2 border-background bg-foreground"
          style={{ right: -4, bottom: -4, minWidth: size >= 60 ? 24 : 18, minHeight: size >= 60 ? 24 : 18, paddingHorizontal: 4, ...(ios ? { borderColor: c.systemBackground, backgroundColor: c.label } : {}) }}
        >
          <Text maxFontSizeMultiplier={2} className="text-xs font-medium text-background" style={{ fontSize: 12, lineHeight: 14, fontVariant: ["tabular-nums"], ...(ios ? { color: c.systemBackground } : {}) }}>
            {level}
          </Text>
        </View>
      )}
      {viaAgent && marks && <ViaAgentMark name={viaAgent.displayName} />}
    </View>
  );
}

function ViaAgentMark({ name }: { name: string }) {
  const c = useColors();
  const { t } = useLingui();
  const color = String(useCSSVariable("--color-agent-mark"));
  return (
    <View accessible accessibilityLabel={t`via ${ph({ agent: name })}`} style={{ position: "absolute", left: -6, bottom: -6, padding: 2, borderRadius: RADIUS.control, backgroundColor: c.systemBackground }}>
      <View className="size-4 items-center justify-center rounded-sm border border-input bg-muted">
        <Symbol name="sparkles" size={10} color={color} />
      </View>
    </View>
  );
}

const EMOJI_RIM = { textShadowColor: "#FFFFFF", textShadowRadius: 1.5, textShadowOffset: { width: 0, height: 0 } };

type Tag = { id: string; name: string; color: string; emoji?: string | null; isPublic: boolean };

/**
 * Member tags after a name (the tag's own emoji, from data, then its name), in the tag's own colour (in dark, a deep
 * tint of it under light text, and a light rim on the emoji: many are dark drawings); admin-only ones carry a lock. `max` shows that many and a "+N" for the rest (compact rows: comments, feed).
 */
export function MemberTags({ tags, max }: { tags?: Tag[] | null; max?: number }) {
  const c = useColors();
  const dark = useUniwind().theme === "dark";
  if (!tags?.length) return null;
  const shown = max ? tags.slice(0, max) : tags;
  const more = tags.length - shown.length;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4, flexShrink: 1, maxWidth: "100%" }}>
      {shown.map((tag) => (
        <Badge key={tag.id} icon={tag.isPublic ? undefined : "lock.fill"} colors={tagColors(tag.color, dark ? "dark" : "light")}>
          {tag.emoji ? <Text style={dark && EMOJI_RIM}>{`${tag.emoji} `}</Text> : null}
          {tag.name}
        </Badge>
      ))}
      {more > 0 && (
        <Text dynamicTypeRamp={ios ? "caption1" : undefined} style={{ fontSize: 12, color: c.secondaryLabel }}>
          +{more}
        </Text>
      )}
    </View>
  );
}

/** Avatar, name (opens the profile), the grey Agent mark and a line under it (time, space, "via …"). */
export function AuthorLine({ author, meta, size = 36, viaAgent }: { author: AvatarActor & { id: string; tags?: Tag[] | null }; meta?: string; size?: number; viaAgent?: { displayName: string } | null }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="link"
      className="min-w-0 flex-1 flex-row items-center gap-2.5"
      style={({ pressed }) => ({ minHeight: ios ? 44 : 48, opacity: pressed && ios ? PRESSED_OPACITY : 1 })}
      onPress={() => router.push({ pathname: "/members/[actorId]", params: { actorId: author.id } })}
    >
      <ActorAvatar actor={author} size={size} viaAgent={viaAgent} />
      <View className="min-w-0 flex-1">
        <View className="flex-row flex-wrap items-center gap-1.5">
          <Text numberOfLines={1} dynamicTypeRamp={ios ? "subheadline" : undefined} className="text-sm font-semibold text-foreground" style={ios ? { color: c.label, fontSize: 15 } : undefined}>
            {author.displayName}
          </Text>
          {author.kind === "agent" && <AgentBadge />}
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
