import { useLingui } from "@lingui/react/macro";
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
import { liveStatus, openLiveSession, type LiveRoom, type LiveRoomSession } from "@/lib/live-session";
import { RADIUS } from "@/lib/style";

const noop = () => () => {};

function Awake() {
  useKeepAwake();
  return null;
}

function canRejoin(session: LiveRoomSession) {
  return session.room.state === "live" && !session.me && !session.room.kicked && !session.error;
}

/** Owns room membership for the lifetime of the immersive screen. */
export function LiveRoomScreen({ eventId }: { eventId: string }) {
  useLiveRoomGuard();
  const { t } = useLingui();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const live = useQuery({
    ...orpc.live.get.queryOptions({ input: { eventId } }),
    refetchInterval: (q) => (q.state.data?.state === "live" ? false : 15_000),
  });
  const event = useQuery(orpc.events.get.queryOptions({ input: { eventId } }));
  const [session, setSession] = useState<LiveRoomSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [roster, setRoster] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const joining = useRef(false);
  const mounted = useRef(true);
  const sessionRef = useRef<LiveRoomSession | null>(null);
  useSyncExternalStore(session?.subscribe ?? noop, () => session?.version ?? 0);

  const refresh = useCallback(
    (room: LiveRoom) => queryClient.setQueryData(orpc.live.get.queryKey({ input: { eventId } }), room),
    [eventId, queryClient],
  );
  const rejoin = useCallback((old: LiveRoomSession) => {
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
        const next = await openLiveSession(room);
        if (!mounted.current) {
          next.close();
          await client.live.leave({ roomId }).catch(() => {});
          return;
        }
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
  const end = useMutation({
    ...orpc.live.end.mutationOptions(),
    onSuccess: (room) => {
      sessionRef.current?.close();
      sessionRef.current = null;
      setSession(null);
      refresh(room);
    },
    onError: (e) => setError(errorMessage(e)),
  });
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
      ? t`No camera or microphone access, so you can't go live. Allow Terminus to use the camera and microphone in Settings.`
      : session?.mediaError === "unavailable"
        ? t`Couldn't turn on the camera or microphone`
        : null;
  const reconnecting =
    session?.transport === "livekit" && joined && !session.error && session.connection !== "connected"
      ? session.connection === "connecting"
        ? t`Connecting to the live server…`
        : t`Unstable connection. Reconnecting…`
      : null;
  const banner = mediaMessage ?? (joined ? (session?.error ?? error ?? reconnecting) : null);

  let stateMessage = t`Connecting…`;
  if (room?.kicked) stateMessage = t`The host removed you from the live room. You can come back once the host allows it.`;
  else if (room?.state === "ended") stateMessage = t`The live session has ended. It wasn't recorded.`;
  else if (error) stateMessage = error;
  else if (session?.error) stateMessage = session.error;
  else if (dropped) stateMessage = t`You left the live room`;
  else if (room?.state === "scheduled") {
    stateMessage = room.canHost
      ? t`Once you start, members who can see this event can join and watch.`
      : t`The host hasn't started yet. This page updates automatically when they do.`;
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
              {error && <TextButton label={t`Try again`} onPress={retry} />}
              {!error && dropped && session && <TextButton label={t`Rejoin`} onPress={() => rejoin(session)} />}
              {!error && room.state === "scheduled" && room.canHost && (
                <TextButton label={t`Go live`} onPress={() => start.mutate({ eventId })} />
              )}
            </>
          )}
        </View>
      )}
      <View style={[styles.topBar, { top: insets.top + 8 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={t`Leave live`} onPress={close} style={styles.close}>
          <Symbol name="xmark" size={20} color="white" />
        </Pressable>
        <View style={styles.topTitle}>
          <Text numberOfLines={1} style={styles.title}>
            {event.data?.title ?? t({ message: "Event", context: "fallback title" })}
          </Text>
          {room?.state === "live" && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t`See who's here`}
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
            accessibilityLabel={t`End live`}
            onPress={() =>
              confirmAction(t`End this live session?`, t`Everyone will be removed from the live room.`, t`End live`, () => end.mutate({ eventId }))
            }
          >
            <Text numberOfLines={1} style={styles.end}>{t({ message: "End", context: "live" })}</Text>
          </Pressable>
        ) : (
          <View style={styles.topSpacer} />
        )}
      </View>
      {(banner || session?.audioOnly) && (
        <View style={[styles.banner, { top: insets.top + 78 }]}>
          {banner && <Text style={styles.white}>{banner}</Text>}
          {session?.audioOnly && <Text style={styles.white}>{t`Audio only: no camera available`}</Text>}
          {session?.mediaError === "denied" && (
            <TextButton label={t`Open Settings`} onPress={() => void Linking.openSettings()} />
          )}
          {joined && error && <TextButton label={t`Try again`} onPress={retry} />}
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
  livePill: { backgroundColor: "#bd2635", borderRadius: RADIUS.full, paddingHorizontal: 10, paddingVertical: 3, marginTop: 4 },
  liveText: { color: "white", fontSize: 12 },
  end: { color: "#ff6975", fontWeight: "600", padding: 8 },
  topSpacer: { width: 44 },
  banner: {
    position: "absolute",
    left: 20,
    right: 20,
    padding: 12,
    borderRadius: RADIUS.container,
    backgroundColor: "rgba(50,25,25,0.9)",
  },
  white: { color: "white" },
  button: { padding: 10 },
  buttonText: { color: "#df5361", fontWeight: "600" },
});
