import { useQueryClient } from "@tanstack/react-query";
import { deviceTimeZone } from "@terminus/client";
import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { client, orpc } from "@/lib/api";
import { syncMemberTimezone } from "@/lib/event-time";
import type { Me } from "@/lib/types";

/**
 * Keeps the active member's time zone synced with this device (when the member follows device time) on app launch,
 * sign-in, community switch, and return to foreground.
 */
export function useTimezoneSync(member?: Me) {
  const queryClient = useQueryClient();
  const [foregroundTick, setForegroundTick] = useState(0);
  const reportedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (Platform.OS === "web") return;
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") setForegroundTick((n) => n + 1);
    });
    return () => sub.remove();
  }, []);

  const memberId = member?.id;
  const communityId = member?.communityId;
  const memberTimezone = member?.timezone ?? null;

  useEffect(() => {
    if (!memberId || !communityId) {
      reportedKeyRef.current = null;
      return;
    }
    const zone = deviceTimeZone();
    if (!zone || memberTimezone === zone) {
      reportedKeyRef.current = null;
      return;
    }
    const key = `${memberId}:${communityId}:${memberTimezone ?? ""}:${zone}`;
    if (reportedKeyRef.current === key) return;
    reportedKeyRef.current = key;

    let cancelled = false;
    void syncMemberTimezone({
      member: { id: memberId, communityId, timezone: memberTimezone },
      deviceZone: zone,
      setTimezone: (input) => client.me.setTimezone(input),
      queryClient,
      meQueryKey: orpc.me.get.queryKey(),
      profileQueryKey: orpc.me.profile.queryKey(),
      isCancelled: () => cancelled,
    }).catch(() => {
      if (reportedKeyRef.current === key) reportedKeyRef.current = null;
    });
    return () => {
      cancelled = true;
    };
  }, [memberId, communityId, memberTimezone, foregroundTick, queryClient]);
}
