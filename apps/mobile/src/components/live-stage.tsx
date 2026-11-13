import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { Symbol } from "@/components/symbol";
import { haptics } from "@/lib/haptics";
import { publishes, type LiveSession } from "@/lib/live-session";
import { m3Palettes } from "@/lib/material";
import { useM3 } from "@/lib/theme";
import { RTCView } from "@/lib/webrtc";

const roles = { host: "主持人", guest: "嘉宾", viewer: "观众" } as const;

/** Keeps video full bleed while captions clear the controls only on the bottom tile. */
export function LiveStage({ session, bottom }: { session: LiveSession; bottom: number }) {
  const speakers = session.room.participants.filter((p) => publishes(p.role));
  return (
    <View style={styles.stage}>
      {speakers.length === 0 ? (
        <View style={styles.center}>
          <Text style={styles.empty}>主持人暂时离开了，回来后画面会自动恢复。</Text>
        </View>
      ) : (
        speakers.map((participant, index) => {
          const mine = participant.id === session.participantId;
          const stream = mine ? session.local : session.remoteStream(participant.id);
          const off = mine && !!stream && !session.enabled("video");
          const captionBottom = index === speakers.length - 1 ? bottom + 110 : 12;
          return (
            <View
              key={participant.id}
              accessibilityLabel={`${roles[participant.role]} ${participant.actor.displayName} 的画面`}
              style={styles.tile}
            >
              {stream && !off && (
                <RTCView
                  key={`${stream.id}-${stream.getVideoTracks().length}`}
                  streamURL={stream.toURL()}
                  objectFit={mine ? "cover" : "contain"}
                  mirror={mine && session.facing === "user"}
                  zOrder={0}
                  style={styles.video}
                />
              )}
              {(!stream || off) && (
                <View style={styles.placeholder}>
                  {off ? (
                    <>
                      <Text style={styles.initial}>{participant.actor.displayName.slice(0, 1)}</Text>
                      <Text style={styles.white}>摄像头已关闭</Text>
                    </>
                  ) : (
                    <>
                      <ActivityIndicator color="white" />
                      <Text style={styles.white}>连接中…</Text>
                    </>
                  )}
                </View>
              )}
              <Text style={[styles.caption, { bottom: captionBottom }]}>
                {participant.actor.displayName} · {roles[participant.role]}
              </Text>
            </View>
          );
        })
      )}
    </View>
  );
}

/** Media controls remain available over the video, including the viewer's leave action. */
export function LiveControls({
  session,
  onLeave,
  bottom,
}: {
  session: LiveSession;
  onLeave: () => void;
  bottom: number;
}) {
  const palette = useM3();
  const m = m3Palettes?.dark ?? palette;
  const android = process.env.EXPO_OS === "android";
  const audioEnabled = session.enabled("audio");
  const videoEnabled = session.enabled("video");
  const toggle = (kind: "audio" | "video") => {
    haptics.selection();
    session.toggle(kind);
  };
  const button = (name: string, label: string, action: () => void, off = false, leave = false) => {
    const backgroundColor = leave
      ? ((android ? m?.error : "#d52f3e") ?? "#d52f3e")
      : off
        ? "white"
        : android
          ? (m?.surfaceContainerHighest ?? "#49454f")
          : "rgba(255,255,255,0.18)";
    const color = off ? "#222" : leave && android ? (m?.onError ?? "white") : "white";
    return (
      <Pressable
        key={label}
        accessibilityRole="button"
        accessibilityLabel={label}
        android_ripple={{ color: "#ffffff40", radius: 28, foreground: true }}
        onPress={action}
        style={styles.control}
      >
        {({ pressed }) => (
          <>
            <View style={[styles.controlButton, { backgroundColor, opacity: !android && pressed ? 0.6 : 1 }]}>
              <Symbol name={name} size={24} color={color} />
            </View>
            <Text accessible={false} importantForAccessibility="no" style={styles.controlLabel}>
              {label}
            </Text>
          </>
        )}
      </Pressable>
    );
  };
  return (
    <View style={[styles.controls, { bottom: bottom + 16 }]}>
      {session.me && publishes(session.me.role) && (
        <>
          {button(
            audioEnabled ? "mic" : "mic.slash",
            audioEnabled ? "静音" : "取消静音",
            () => toggle("audio"),
            !audioEnabled,
          )}
          {button(
            videoEnabled ? "video" : "video.slash",
            videoEnabled ? "关闭摄像头" : "打开摄像头",
            () => toggle("video"),
            !videoEnabled,
          )}
          {button("arrow.triangle.2.circlepath.camera", "翻转", () => {
            haptics.selection();
            void session.switchCamera();
          })}
        </>
      )}
      {button("phone.down.fill", "离开", onLeave, false, true)}
    </View>
  );
}

const styles = StyleSheet.create({
  stage: { flex: 1, gap: 2 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  empty: { color: "white", textAlign: "center", padding: 20 },
  tile: { flex: 1, backgroundColor: "#171717" },
  video: { flex: 1 },
  placeholder: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  white: { color: "white" },
  initial: { color: "white", fontSize: 40 },
  caption: {
    color: "white",
    position: "absolute",
    left: 12,
    overflow: "hidden",
    borderRadius: 12,
    backgroundColor: "rgba(0,0,0,0.6)",
    padding: 7,
  },
  controls: { position: "absolute", left: 0, right: 0, flexDirection: "row", justifyContent: "center", gap: 22 },
  control: { alignItems: "center", gap: 5 },
  controlButton: { width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center" },
  controlLabel: { color: "white", fontSize: 12, fontWeight: "500" },
});
