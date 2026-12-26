import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import { errorMessage } from "@terminus/client";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View, type ColorValue } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Image } from "@/components/photo";
import { client, fileSource } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { confirmAction } from "@/lib/confirm";
import type { LiveRoom, LiveRoomSession } from "@/lib/live-session";
import { useM3 } from "@/lib/theme";
import { RADIUS, RIPPLE } from "@/lib/style";

/** Role names in the live room. */
const roles = { host: msg`Host`, guest: msg`Guest`, viewer: msg`Viewer` } as const;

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
    <Pressable android_ripple={RIPPLE}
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
  session: LiveRoomSession;
  visible: boolean;
  onClose: () => void;
  refresh: (room: LiveRoom) => void;
}) {
  const { t } = useLingui();
  const room = session.room;
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const m = useM3("dark");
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
  const stageFull = room.participants.filter((p) => p.role === "guest").length >= room.maxGuests;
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
          <Pressable accessibilityRole="button" accessibilityLabel={t`Close`} onPress={onClose} style={styles.scrim} />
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
            <Text numberOfLines={1} style={android ? styles.title : styles.iosTitle}>{plural(room.participants.length, { one: "# online", other: "# online" })}</Text>
            <View style={android ? undefined : styles.iosDone}>
              <TextButton label={t`Done`} onPress={onClose} color={tint} />
            </View>
          </View>
          {!android && <View style={styles.separator} />}
          {act.error && <Text style={styles.error}>{errorMessage(act.error)}</Text>}
          <ScrollView contentContainerStyle={!android ? styles.iosList : undefined}>
            {room.participants.map((participant) => {
              const name = participant.actor.displayName;
              const role = t(roles[participant.role]);
              return (
              <View key={participant.id} style={styles.row}>
                <RosterAvatar actor={participant.actor} />
                <Text style={styles.name}>
                  {participant.id === session.participantId ? t`${name} (you) · ${role}` : t`${name} · ${role}`}
                </Text>
                {room.canHost && participant.role !== "host" && (
                  <>
                    <TextButton
                      label={participant.role === "guest" ? t`Remove from stage` : t`Invite to stage`}
                      color={tint}
                      disabled={act.isPending || (participant.role === "viewer" && stageFull)}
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
                      label={t({ message: "Remove", context: "live room" })}
                      color="#ff6975"
                      disabled={act.isPending}
                      onPress={() =>
                        confirmAction(t`Remove from the live room?`, t`Remove ${name}?`, t({ message: "Remove", context: "live room" }), () =>
                          act.mutate(() => client.live.remove({ roomId, actorId: participant.actor.id })),
                        )
                      }
                    />
                  </>
                )}
              </View>
              );
            })}
            {room.canHost && room.removed.length > 0 && (
              <>
                <Text style={styles.removedTitle}>{t`Removed`}</Text>
                {room.removed.map((actor) => (
                  <View key={actor.id} style={styles.row}>
                    <RosterAvatar actor={actor} />
                    <Text style={styles.name}>{actor.displayName}</Text>
                    <TextButton
                      label={t`Allow back in`}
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
    borderRadius: RADIUS.full,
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
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingVertical: 10 },
  name: { color: "white", flex: 1, minWidth: 120 },
  removedTitle: { color: "white", marginTop: 20 },
  button: { padding: 10 },
  disabled: { opacity: 0.4 },
  buttonText: { fontWeight: "600" },
});
