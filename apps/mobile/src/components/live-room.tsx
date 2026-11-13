import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { errorMessage } from "@terminus/client";
import { useKeepAwake } from "expo-keep-awake";
import { router } from "expo-router";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, AppState, BackHandler, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LiveRoster } from "@/components/live-roster";
import { LiveControls, LiveStage } from "@/components/live-stage";
import { Symbol } from "@/components/symbol";
import { ErrorState } from "@/components/ui";
import { client, orpc } from "@/lib/api";
import { confirmAction } from "@/lib/confirm";
import { useLiveRoomGuard } from "@/lib/live-guard";
import { LiveSession, liveStatus, type LiveRoom } from "@/lib/live-session";

const noop = () => () => {};

function Awake() {
  useKeepAwake();
  return null;
}

function canRejoin(session: LiveSession) {
  return session.room.state === "live" && !session.me && !session.room.kicked && !session.error;
}

/** Owns room membership for the lifetime of the immersive screen. */
export function LiveRoomScreen({ eventId }: { eventId: string }) {
  useLiveRoomGuard();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const live = useQuery({
    ...orpc.live.get.queryOptions({ input: { eventId } }),
    refetchInterval: (q) => (q.state.data?.state === "live" ? false : 15_000),
  });
  const event = useQuery(orpc.events.get.queryOptions({ input: { eventId } }));
  const [session, setSession] = useState<LiveSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [roster, setRoster] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const joining = useRef(false);
  const mounted = useRef(true);
  const sessionRef = useRef<LiveSession | null>(null);
  useSyncExternalStore(session?.subscribe ?? noop, () => session?.version ?? 0);

  const refresh = useCallback(
    (room: LiveRoom) => queryClient.setQueryData(orpc.live.get.queryKey({ input: { eventId } }), room),
    [eventId, queryClient],
  );
  const rejoin = useCallback((old: LiveSession) => {
    if (sessionRef.current !== old || !canRejoin(old)) return;
    sessionRef.current = null;
    setSession(null);
    setError(null);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const current = sessionRef.current;
      sessionRef.current = null;
      if (current) void current.leave().catch(() => {});
    };
  }, []);
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      router.back();
      return true;
    });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      const current = sessionRef.current;
      if (!current) return;
      // A heartbeat can discover that the server expired membership while the app was suspended.
      void current.heartbeat().then(() => {
        if (mounted.current) rejoin(current);
      });
    });
    return () => sub.remove();
  }, [rejoin]);

  const roomId = live.data?.state === "live" && !live.data.kicked ? live.data.roomId : null;
  useEffect(() => {
    if (!roomId || sessionRef.current || joining.current || error) return;
    joining.current = true;
    void (async () => {
      try {
        const room = await client.live.join({ roomId });
        if (!mounted.current) {
          await client.live.leave({ roomId }).catch(() => {});
          return;
        }
        refresh(room);
        const next = new LiveSession(room);
        sessionRef.current = next;
        setSession(next);
        await next.start();
      } catch (e) {
        if (mounted.current) setError(errorMessage(e));
      } finally {
        joining.current = false;
      }
    })();
  }, [roomId, attempt, error, refresh]);

  const start = useMutation(
    orpc.live.start.mutationOptions({ onSuccess: refresh, onError: (e) => setError(errorMessage(e)) }),
  );
  const end = useMutation(
    orpc.live.end.mutationOptions({
      onSuccess: (room) => {
        sessionRef.current?.close();
        sessionRef.current = null;
        setSession(null);
        refresh(room);
      },
      onError: (e) => setError(errorMessage(e)),
    }),
  );
  const room = session?.room ?? live.data;
  const joined = !!session && !!room?.me && room.state === "live";
  const dropped = !!session && canRejoin(session);
  const close = () => router.back();
  const retry = () => {
    setError(null);
    setAttempt((n) => n + 1);
  };
  const mediaMessage =
    session?.mediaError === "denied"
      ? "没有相机或麦克风权限，无法开播。请在系统设置中允许 Terminus 使用相机和麦克风。"
      : session?.mediaError === "unavailable"
        ? "无法打开摄像头或麦克风"
        : null;
  const banner = mediaMessage ?? (joined ? (session?.error ?? error) : null);

  let stateMessage = "连接中…";
  if (room?.kicked) stateMessage = "你已被主持人移出直播间，主持人允许后才能再进入。";
  else if (room?.state === "ended") stateMessage = "直播已经结束，本次直播没有录像。";
  else if (error) stateMessage = error;
  else if (session?.error) stateMessage = session.error;
  else if (dropped) stateMessage = "你已离开直播间";
  else if (room?.state === "scheduled") {
    stateMessage = room.canHost
      ? "开始后，能看到这个活动的成员可以进入观看。"
      : "主持人还没有开始直播，开始后这里会自动更新。";
  }

  return (
    <View style={styles.screen}>
      {joined && session ? (
        <>
          <Awake />
          <LiveStage session={session} bottom={insets.bottom} />
          <LiveControls session={session} onLeave={close} bottom={insets.bottom} />
        </>
      ) : (
        <View style={styles.center}>
          {live.isError ? (
            <ErrorState error={live.error} onRetry={() => void live.refetch()} />
          ) : !room ? (
            <ActivityIndicator color="white" />
          ) : (
            <>
              <Text style={styles.stateMessage}>{stateMessage}</Text>
              {error && <TextButton label="重试" onPress={retry} />}
              {!error && dropped && session && <TextButton label="重新进入" onPress={() => rejoin(session)} />}
              {!error && room.state === "scheduled" && room.canHost && (
                <TextButton label="开始直播" onPress={() => start.mutate({ eventId })} />
              )}
            </>
          )}
        </View>
      )}
      <View style={[styles.topBar, { top: insets.top + 8 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="离开直播" onPress={close} style={styles.close}>
          <Symbol name="xmark" size={20} color="white" />
        </Pressable>
        <View style={styles.topTitle}>
          <Text numberOfLines={1} style={styles.title}>
            {event.data?.title ?? "活动"}
          </Text>
          {room?.state === "live" && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="查看在线成员"
              onPress={() => setRoster(true)}
              style={styles.livePill}
            >
              <Text style={styles.liveText}>● {liveStatus(room)}</Text>
            </Pressable>
          )}
        </View>
        {room?.canHost && room.state === "live" ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="结束直播"
            onPress={() =>
              confirmAction("结束这场直播？", "所有人都会被请出直播间。", "结束直播", () => end.mutate({ eventId }))
            }
          >
            <Text style={styles.end}>结束</Text>
          </Pressable>
        ) : (
          <View style={styles.topSpacer} />
        )}
      </View>
      {(banner || session?.audioOnly) && (
        <View style={[styles.banner, { top: insets.top + 78 }]}>
          {banner && <Text style={styles.white}>{banner}</Text>}
          {session?.audioOnly && <Text style={styles.white}>仅音频：没有可用的摄像头</Text>}
          {session?.mediaError === "denied" && (
            <TextButton label="打开设置" onPress={() => void Linking.openSettings()} />
          )}
          {joined && error && <TextButton label="重试" onPress={retry} />}
        </View>
      )}
      {session && joined && (
        <LiveRoster session={session} visible={roster} onClose={() => setRoster(false)} refresh={refresh} />
      )}
    </View>
  );
}

function TextButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={styles.button}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#000" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 30 },
  stateMessage: { color: "white", textAlign: "center", fontSize: 16 },
  topBar: { position: "absolute", left: 16, right: 16, flexDirection: "row", alignItems: "center", gap: 10 },
  close: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "rgba(0,0,0,0.5)",
    alignItems: "center",
    justifyContent: "center",
  },
  topTitle: { flex: 1, alignItems: "center" },
  title: { color: "white", fontWeight: "600" },
  livePill: { backgroundColor: "#bd2635", borderRadius: 20, paddingHorizontal: 10, paddingVertical: 3, marginTop: 4 },
  liveText: { color: "white", fontSize: 12 },
  end: { color: "#ff6975", fontWeight: "600", padding: 8 },
  topSpacer: { width: 44 },
  banner: {
    position: "absolute",
    left: 20,
    right: 20,
    padding: 12,
    borderRadius: 12,
    backgroundColor: "rgba(50,25,25,0.9)",
  },
  white: { color: "white" },
  button: { padding: 10 },
  buttonText: { color: "#df5361", fontWeight: "600" },
});
