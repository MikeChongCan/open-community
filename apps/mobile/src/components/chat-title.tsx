import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { onlineLabel } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import type { Conversation } from "@/lib/types";
import { PRESSED_OPACITY, RIPPLE } from "@/lib/style";

/** The bar of a direct message: their face, name and presence; a tap opens their profile. */
export function ChatTitle({ other }: { other: Conversation["participants"][number] }) {
  const c = useColors();
  // The conversation does not carry presence; nothing is said about it until the profile has arrived.
  const profile = useQuery({ ...orpc.members.profile.queryOptions({ input: { actorId: other.id } }), enabled: other.kind === "human" });
  const online = other.kind === "human" ? profile.data?.online : undefined;
  return (
    <Pressable android_ripple={RIPPLE} hitSlop={4}
      accessibilityRole="link"
      accessibilityLabel={online ? `${other.displayName}, ${onlineLabel(online)}` : other.displayName}
      onPress={() => router.push({ pathname: "/members/[actorId]", params: { actorId: other.id } })}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, maxWidth: 240, opacity: pressed ? PRESSED_OPACITY : 1 })}
    >
      <ActorAvatar actor={other} size={32} />
      <View style={{ flexShrink: 1 }}>
        <Text numberOfLines={1} allowFontScaling={false} style={{ fontSize: 17, fontWeight: "600", color: c.label }}>
          {other.displayName}
        </Text>
        {online && (
          <Text numberOfLines={1} allowFontScaling={false} style={{ fontSize: 12, color: c.secondaryLabel }}>
            {onlineLabel(online)}
          </Text>
        )}
      </View>
    </Pressable>
  );
}
