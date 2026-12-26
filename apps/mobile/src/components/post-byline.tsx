import { useLingui } from "@lingui/react/macro";
import { router } from "expo-router";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import { ActorAvatar, MemberTags } from "@/components/actor";
import { Symbol } from "@/components/symbol";
import { AgentBadge } from "@/components/ui";
import { useColors } from "@/lib/colors";
import { PRESSED_OPACITY } from "@/lib/style";
import type { Post } from "@/lib/types";

const ios = process.env.EXPO_OS === "ios";

/**
 * Who wrote it, before what they wrote: avatar, name, the Agent label and one member tag, then one quiet line (space,
 * topics, time, "via …", on a second line when they do not fit) that ends with the pin of a pinned post. The same in every feed; opens the profile.
 */
export function PostByline({ post, author, meta, pinned = false }: { post: Post; author: NonNullable<Post["author"]>; meta: string[]; pinned?: boolean }) {
  const { t } = useLingui();
  const c = useColors();
  const large = useWindowDimensions().fontScale >= 1.6;
  const line = meta.filter(Boolean).join(" · ");
  const metaText = { fontSize: ios ? 13 : 12, lineHeight: ios ? 18 : 16, color: c.secondaryLabel };
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => router.push({ pathname: "/members/[actorId]", params: { actorId: author.id } })}
      android_ripple={ios ? undefined : { color: `${c.label as string}1F`, foreground: true }}
      // At large text the lines stack high: the face stays with the name.
      style={({ pressed }) => ({ flexDirection: "row", alignItems: large ? "flex-start" : "center", gap: 10, minHeight: ios ? 44 : 48, opacity: pressed && ios ? PRESSED_OPACITY : 1 })}
    >
      <ActorAvatar actor={author} size={40} viaAgent={post.viaAgent} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6 }}>
          <Text numberOfLines={large ? 2 : 1} dynamicTypeRamp={ios ? "subheadline" : undefined} style={{ flexShrink: 1, fontSize: ios ? 15 : 14, lineHeight: 20, fontWeight: "600", color: c.label }}>
            {author.displayName}
          </Text>
          {author.kind === "agent" && <AgentBadge />}
          <MemberTags tags={author.tags} max={1} />
        </View>
        {(line || pinned) && (
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6 }}>
            {!!line && (
              <Text numberOfLines={large ? 4 : 2} dynamicTypeRamp={ios ? "footnote" : undefined} style={[metaText, { flexShrink: 1 }]}>
                {line}
              </Text>
            )}
            {pinned && (
              <View accessible accessibilityLabel={t`Pinned`} style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                <Symbol name="pin.fill" size={11} color={c.secondaryLabel} />
                <Text dynamicTypeRamp={ios ? "footnote" : undefined} style={metaText}>
                  {t`Pinned`}
                </Text>
              </View>
            )}
          </View>
        )}
      </View>
    </Pressable>
  );
}
