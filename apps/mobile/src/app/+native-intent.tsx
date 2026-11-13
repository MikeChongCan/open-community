import { Linking } from "react-native";
import { inLiveRoom, openUnlessLive } from "@/lib/live-guard";

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  try {
    if (initial || !inLiveRoom()) return path;
    openUnlessLive(() => { void Linking.openURL(path).catch(() => {}); });
    return null;
  } catch {
    return path;
  }
}
