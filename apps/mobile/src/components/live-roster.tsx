import { useMutation } from "@tanstack/react-query";
import { errorMessage } from "@terminus/client";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View, type ColorValue } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Image } from "@/components/photo";
import { client, fileSource } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { confirmAction } from "@/lib/confirm";
import type { LiveRoom, LiveSession } from "@/lib/live-session";
import { m3Palettes } from "@/lib/material";
import { useM3 } from "@/lib/theme";

const roles = { host: "主持人", guest: "嘉宾", viewer: "观众" } as const;

function TextButton({
  label,
  onPress,
  disabled,
  color,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  color: ColorValue;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, disabled && styles.disabled]}
    >
      <Text style={[styles.buttonText, { color }]}>{label}</Text>
    </Pressable>
  );
}

function RosterAvatar({ actor }: { actor: { displayName: string; avatarUrl?: string | null } }) {
  return (
    <View style={styles.avatar} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {actor.avatarUrl ? (
        <Image source={fileSource(actor.avatarUrl)} style={styles.avatarImage} />
      ) : (
        <Text style={styles.avatarInitial}>{actor.displayName.slice(0, 1)}</Text>
      )}
    </View>
  );
}

/** Host actions update the query and the session's ordered roster together. */
export function LiveRoster({
  session,
  visible,
  onClose,
  refresh,
}: {
  session: LiveSession;
  visible: boolean;
  onClose: () => void;
  refresh: (room: LiveRoom) => void;
}) {
  const room = session.room;
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const palette = useM3();
  const m = m3Palettes?.dark ?? palette;
  const android = process.env.EXPO_OS === "android";
  const tint = android ? (m?.primary ?? "#d0bcff") : colors.tint;
  const act = useMutation({
    mutationFn: (run: () => Promise<LiveRoom>) => run(),
    onSuccess: (next) => {
      refresh(next);
      void session.sync(next);
    },
  });
  const roomId = room.roomId!;
  const hasGuest = room.participants.some((p) => p.role === "guest");
  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle={android ? "overFullScreen" : "pageSheet"}
      transparent={android}
      onRequestClose={onClose}
    >
      <View style={[styles.modal, android ? styles.androidModal : styles.iosModal]}>
        {android && (
          <Pressable accessibilityRole="button" accessibilityLabel="关闭" onPress={onClose} style={styles.scrim} />
        )}
        <View
          style={
            android
              ? [
                  styles.sheet,
                  { backgroundColor: m?.surfaceContainerLow ?? "#242127", paddingBottom: insets.bottom + 20 },
                ]
              : styles.iosSheet
          }
        >
          {android && <View style={styles.handle} />}
          <View style={android ? styles.header : styles.iosHeader}>
            <Text style={android ? styles.title : styles.iosTitle}>在线 {room.participants.length} 人</Text>
            <View style={android ? undefined : styles.iosDone}>
              <TextButton label="完成" onPress={onClose} color={tint} />
            </View>
          </View>
          {!android && <View style={styles.separator} />}
          {act.error && <Text style={styles.error}>{errorMessage(act.error)}</Text>}
          <ScrollView contentContainerStyle={!android ? styles.iosList : undefined}>
            {room.participants.map((participant) => (
              <View key={participant.id} style={styles.row}>
                <RosterAvatar actor={participant.actor} />
                <Text style={styles.name}>
                  {participant.actor.displayName}
                  {participant.id === session.participantId ? "（我）" : ""} · {roles[participant.role]}
                </Text>
                {room.canHost && participant.role !== "host" && (
                  <>
                    <TextButton
                      label={participant.role === "guest" ? "下麦" : "邀请上麦"}
                      color={tint}
                      disabled={act.isPending || (participant.role === "viewer" && hasGuest)}
                      onPress={() =>
                        act.mutate(() =>
                          client.live.setRole({
                            roomId,
                            actorId: participant.actor.id,
                            role: participant.role === "guest" ? "viewer" : "guest",
                          }),
                        )
                      }
                    />
                    <TextButton
                      label="移出"
                      color="#ff6975"
                      disabled={act.isPending}
                      onPress={() =>
                        confirmAction("移出直播间？", `确定移出 ${participant.actor.displayName}？`, "移出", () =>
                          act.mutate(() => client.live.remove({ roomId, actorId: participant.actor.id })),
                        )
                      }
                    />
                  </>
                )}
              </View>
            ))}
            {room.canHost && room.removed.length > 0 && (
              <>
                <Text style={styles.removedTitle}>已移出</Text>
                {room.removed.map((actor) => (
                  <View key={actor.id} style={styles.row}>
                    <RosterAvatar actor={actor} />
                    <Text style={styles.name}>{actor.displayName}</Text>
                    <TextButton
                      label="允许进入"
                      color={tint}
                      disabled={act.isPending}
                      onPress={() => act.mutate(() => client.live.allow({ roomId, actorId: actor.id }))}
                    />
                  </View>
                ))}
              </>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modal: { flex: 1 },
  androidModal: { justifyContent: "flex-end", backgroundColor: "#0008" },
  iosModal: { backgroundColor: "#191919" },
  iosSheet: { flex: 1, backgroundColor: "#191919" },
  iosHeader: { height: 56, alignItems: "center", justifyContent: "center" },
  iosTitle: { color: "white", fontSize: 17, fontWeight: "600" },
  iosDone: { position: "absolute", right: 10 },
  separator: { height: StyleSheet.hairlineWidth, backgroundColor: "#555" },
  iosList: { paddingHorizontal: 20, paddingBottom: 20 },
  avatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.18)",
  },
  avatarImage: { width: 32, height: 32 },
  avatarInitial: { color: "white", fontSize: 14, fontWeight: "600" },
  scrim: { flex: 1 },
  sheet: { maxHeight: "85%", minHeight: "50%", borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 20 },
  handle: { alignSelf: "center", width: 32, height: 4, backgroundColor: "#aaa", borderRadius: 2, marginBottom: 12 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  title: { color: "white", fontSize: 20, fontWeight: "600" },
  error: { color: "#ff6975" },
  row: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10 },
  name: { color: "white", flex: 1 },
  removedTitle: { color: "white", marginTop: 20 },
  button: { padding: 10 },
  disabled: { opacity: 0.4 },
  buttonText: { fontWeight: "600" },
});
