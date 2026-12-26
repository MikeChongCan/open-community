import { focusManager, onlineManager, type QueryClient } from "@tanstack/react-query";
import { Directory, File, Paths } from "expo-file-system";
import * as Network from "expo-network";
import { AppState, Platform } from "react-native";
import { authClient } from "@/lib/api";
import { restoreCache, serializeCache, stateToOnline, throttled } from "@/lib/offline-cache";

const SAVE_DELAY = 2000;

let wired = false;
/** Query connectivity follows the OS, and focus follows the app's foreground state (React Native has no window events). */
export function wireOnlineAndFocus() {
  if (wired) return;
  wired = true;
  onlineManager.setEventListener((setOnline) => {
    void Network.getNetworkStateAsync().then((s) => setOnline(stateToOnline(s)), () => {});
    const sub = Network.addNetworkStateListener((s) => setOnline(stateToOnline(s)));
    return () => sub.remove();
  });
  if (Platform.OS !== "web") {
    focusManager.setEventListener((handleFocus) => {
      const sub = AppState.addEventListener("change", (s) => handleFocus(s === "active"));
      return () => sub.remove();
    });
  }
}

// The web build has no file system module: it keeps nothing offline.
const file = () => (Platform.OS === "web" ? null : new File(new Directory(Paths.document), "terminus-query-cache.json"));

function readFile(): string | null {
  try {
    const f = file();
    return f?.exists ? f.textSync() : null;
  } catch {
    return null;
  }
}

function writeFile(text: string | null) {
  try {
    const f = file();
    if (!f) return;
    if (text === null) {
      if (f.exists) f.delete();
    } else {
      if (!f.exists) f.create();
      f.write(text);
    }
  } catch {
    // The cache is only a convenience: a failed write loses nothing the server does not have.
  }
}

/** Forget what was saved on disk (sign-out, an expired session). */
export const clearSavedCache = () => writeFile(null);

/**
 * Show the last feed, spaces, chats and notifications on a cold start with no network: restore the saved cache into
 * the client, then keep saving it as it changes. Nothing is restored without a stored session. Clearing the client
 * (sign-out) or switching community (the cache is reset) empties what is saved, since the file mirrors the cache.
 */
export async function restoreAndPersist(client: QueryClient): Promise<() => void> {
  if (Platform.OS === "web") return () => {};
  let signedIn = false;
  try {
    signedIn = !!(await authClient.getCookie());
  } catch {
    // No readable session: start from a clean cache.
  }
  if (signedIn) restoreCache(client, readFile());
  else clearSavedCache();

  const saving = throttled(() => writeFile(serializeCache(client)), SAVE_DELAY);
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    // Observers coming and going change nothing that is saved.
    if (event.type === "added" || event.type === "updated" || event.type === "removed") saving.schedule();
  });
  const sub = AppState.addEventListener("change", (s) => {
    if (s !== "active") saving.flush();
  });
  return () => {
    saving.cancel();
    unsubscribe();
    sub.remove();
  };
}
