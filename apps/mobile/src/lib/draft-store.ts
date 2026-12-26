import { Directory, File, Paths } from "expo-file-system";
import { useMemo, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { createDraftStore } from "@/lib/drafts";

const KEY = "terminus-drafts";
const file = (name = KEY) => new File(new Directory(Paths.document), `${name}.json`);
/** Written first, then moved into place: a kill halfway through leaves one whole file. */
const next = () => file(`${KEY}.new`);

/** The web build has no file system module: the browser's storage keeps them. */
const read = () => {
  try {
    if (Platform.OS === "web") return globalThis.localStorage?.getItem(KEY) ?? null;
    const f = [file(), next()].find((x) => x.exists);
    return f ? f.textSync() : null;
  } catch {
    return null;
  }
};

let pending: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

function flush() {
  clearTimeout(timer);
  if (pending === null) return;
  try {
    if (Platform.OS === "web") globalThis.localStorage?.setItem(KEY, pending);
    else {
      const f = next();
      f.create({ overwrite: true });
      f.writeSync(pending);
      f.moveSync(file(), { overwrite: true });
    }
    pending = null;
  } catch {
    // Kept in memory; the next change tries again.
  }
}

export const drafts = createDraftStore({
  read,
  // Every keystroke lands here: write after a short pause, and at once when the app leaves the foreground.
  write: (text) => {
    pending = text;
    clearTimeout(timer);
    timer = setTimeout(flush, 300);
  },
  flush,
});

AppState.addEventListener("change", (state) => {
  if (state !== "active") flush();
});

/** Whose drafts are open; null while the member is not known yet (a field that keeps a draft waits for it). */
export const useDraftActor = () => useSyncExternalStore(drafts.subscribe, drafts.actor, () => null);

/** The open member's drafts. What a screen began with them (an upload) lands there, also after a switch of community. */
export function useOwnDrafts() {
  const actor = useDraftActor();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `own` takes whoever is open
  return useMemo(() => drafts.own(), [actor]);
}

/** One draft, shared by every screen that shows it. */
export function useDraft<T>(key: string) {
  const value = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.get<T>(key),
    () => undefined,
  );
  const own = useOwnDrafts();
  const set = useMemo(() => (next: T | undefined | ((current: T | undefined) => T | undefined)) => own.set<T>(key, next), [own, key]);
  return [value, set] as const;
}
