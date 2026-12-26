import { ph } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatRelative } from "@terminus/client";
import { router } from "expo-router";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import { ActorAvatar } from "@/components/actor";
import { useColors } from "@/lib/colors";
import { formatShortRelative } from "@/lib/short-relative";
import { PRESSED_OPACITY } from "@/lib/style";
import type { Post } from "@/lib/types";

const ios = process.env.EXPO_OS === "ios";
const FACE = 24;

/**
 * Who has been answering, under a card in a list: up to three faces, the latest reply in one line, and when. It opens
 * the post at its comments and reads as one link. At large text the words take two lines under the faces.
 */
export function DiscussionLine({ postId, discussion: { people, lastReply } }: { postId: string; discussion: NonNullable<Post["discussion"]> }) {
  const { t } = useLingui();
  const c = useColors();
  const large = useWindowDimensions().fontScale >= 1.6;
  const name = lastReply.author.displayName;
  const excerpt = lastReply.excerpt;
  const said = excerpt ? t`${ph({ name })} replied: ${excerpt}` : t`${ph({ name })} replied`;
  const who = <Text style={{ fontWeight: "600", color: c.label }}>{name}</Text>;
  const text = { fontSize: 13, lineHeight: 18, color: c.secondaryLabel };
  const time = (
    <Text dynamicTypeRamp={ios ? "footnote" : undefined} style={text}>
      {formatShortRelative(lastReply.createdAt)}
    </Text>
  );
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${said}, ${formatRelative(lastReply.createdAt)}`}
      accessibilityHint={t`Opens the comments`}
      onPress={() => router.push({ pathname: "/posts/[postId]", params: { postId, comments: "1" } })}
      android_ripple={ios ? undefined : { color: `${c.label as string}1F`, foreground: true }}
      style={({ pressed }) => ({
        flexDirection: large ? "column" : "row",
        alignItems: large ? "stretch" : "center",
        gap: large ? 4 : 8,
        minHeight: ios ? 44 : 48,
        marginTop: -8,
        paddingVertical: 4,
        opacity: pressed && ios ? PRESSED_OPACITY : 1,
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ flexDirection: "row" }}>
          {people.map((person, i) => (
            <View key={person.id} style={{ marginLeft: i ? -6 : 0, borderRadius: FACE, borderWidth: 1.5, borderColor: c.systemBackground, zIndex: people.length - i }}>
              <ActorAvatar actor={person} size={FACE} />
            </View>
          ))}
        </View>
        {large && time}
      </View>
      <Text numberOfLines={large ? 2 : 1} dynamicTypeRamp={ios ? "footnote" : undefined} style={[text, !large && { flex: 1 }]}>
        {excerpt ? (
          <>
            <Trans>{who} replied:</Trans> {excerpt}
          </>
        ) : (
          <Trans>{who} replied</Trans>
        )}
      </Text>
      {!large && time}
    </Pressable>
  );
}
