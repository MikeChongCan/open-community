import { Text, View } from "react-native";
import { ActorAvatar } from "@/components/actor";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";
import { RADIUS } from "@/lib/style";
import type { Conversation } from "@/lib/types";

/** Who a conversation is with: the other person, two overlapping faces for a group, the space's mark for a chat space. */
export function RoomAvatar({ room, myId, size }: { room: Conversation; myId?: string; size: number }) {
  const c = useColors();
  const others = room.participants.filter((p) => p.id !== myId);
  if (room.space) {
    return (
      <View style={{ width: size, height: size, borderRadius: RADIUS.container, borderCurve: "continuous", alignItems: "center", justifyContent: "center", backgroundColor: c.secondarySystemFill }}>
        {room.space.emoji ? <Text allowFontScaling={false} style={{ fontSize: size / 2 }}>{room.space.emoji}</Text> : <Symbol name="number" size={size * 0.46} color={c.secondaryLabel} />}
      </View>
    );
  }
  const [first, second] = others;
  if (first && !second) return <ActorAvatar actor={first} size={size} />;
  if (first && second) {
    const face = Math.round(size * 0.65);
    return (
      <View style={{ width: size, height: size }}>
        <View style={{ position: "absolute", top: 0, left: 0 }}>
          <ActorAvatar actor={first} size={face} />
        </View>
        <View style={{ position: "absolute", right: 0, bottom: 0, borderRadius: face, borderWidth: 2, borderColor: c.systemBackground, backgroundColor: c.systemBackground }}>
          <ActorAvatar actor={second} size={face} />
        </View>
      </View>
    );
  }
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, alignItems: "center", justifyContent: "center", backgroundColor: c.secondarySystemFill }}>
      <Symbol name="person.2.fill" size={size * 0.46} color={c.secondaryLabel} />
    </View>
  );
}
