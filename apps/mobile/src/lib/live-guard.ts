import { router } from "expo-router";
import { useEffect } from "react";
import { confirmAction } from "./confirm";
import { t } from "@lingui/core/macro";

const activeRooms = new Set<symbol>();

/** Track mounted live room screens. */
export function useLiveRoomGuard() {
  useEffect(() => {
    const room = Symbol();
    activeRooms.add(room);
    return () => { activeRooms.delete(room); };
  }, []);
}

/** Whether a live room is currently guarded. */
export function inLiveRoom(): boolean {
  return activeRooms.size > 0;
}

/** Ask before opening an external navigation while a room is mounted. */
export function openUnlessLive(open: () => void) {
  if (!inLiveRoom()) {
    open();
    return;
  }
  confirmAction(t`Leave the live room?`, t`Opening this link will take you out of the live room.`, t`Leave and open`, () => {
    activeRooms.clear();
    router.back();
    requestAnimationFrame(open);
  }, t`Stay in the live room`, false);
}
