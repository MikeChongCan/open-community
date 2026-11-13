import { router } from "expo-router";
import { useEffect } from "react";
import { confirmAction } from "./confirm";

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
  confirmAction("离开直播间？", "打开这个链接会离开直播间。", "离开并打开", () => {
    activeRooms.clear();
    router.back();
    requestAnimationFrame(open);
  }, "留在直播间", false);
}
