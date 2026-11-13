import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

/**
 * Small per-device preferences (the theme): SecureStore on native, localStorage on the web. A failed read or write
 * (private browsing, blocked storage) is ignored: the app works with the defaults.
 */
export async function getPref(key: string): Promise<string | null> {
  try {
    if (Platform.OS === "web") return globalThis.localStorage?.getItem(`terminus.${key}`) ?? null;
    return await SecureStore.getItemAsync(`terminus.${key}`);
  } catch {
    return null;
  }
}

export async function setPref(key: string, value: string) {
  try {
    if (Platform.OS === "web") globalThis.localStorage?.setItem(`terminus.${key}`, value);
    else await SecureStore.setItemAsync(`terminus.${key}`, value);
  } catch {
    // Not saved; the choice still applies until the app restarts.
  }
}
