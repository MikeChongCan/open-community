/*
 * Where post drafts are written on this device: IndexedDB, because one of its transactions reads and writes as a single
 * step that no other tab's comes between, and the next one sees what it wrote. That is what lets signing out end every
 * write of the session before it (localStorage gives a tab no such promise about another).
 */

/**
 * Whose drafts these are. The epoch changes whenever somebody else's, or nobody's, session begins (at `since`), `ends`
 * counts the sessions that were ended here (`ended`: when one was last signed out without a mark), and `cleared` is the
 * last marked sign-out this record has removed the drafts for.
 */
export type DeviceSession = { holder: string | null; epoch: string; ends: number; since?: number; ended?: number; cleared?: string };
export type StoredDraft<T> = { updatedAt: number; draft: T };
/** `clear` removes every draft, those this step did not read included. */
export type DeviceState<T> = { session: DeviceSession; drafts: Map<string, StoredDraft<T>>; clear(): void };

export type DraftDevice<T> = {
  /**
   * Runs `act` on what is kept, as one step, and writes what it changed. Entries are replaced, never mutated. `only`
   * reads that one entry and the session, so writing a draft does not read the others.
   */
  run<R>(act: (state: DeviceState<T>) => R, only?: string): Promise<R>;
};

const DATABASE = "terminus-post-drafts";
const STORE = "kept";
const SESSION = "session";
/** A browser that never answers (seen after a restore from the background) must not keep the composer shut. */
const PATIENCE = 2_000;

export function indexedDbDevice<T>(factory: IDBFactory): DraftDevice<T> {
  let opening: Promise<IDBDatabase> | null = null;
  const open = () =>
    (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => {
        const db = request.result;
        db.onclose = db.onversionchange = () => {
          db.close();
          opening = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        opening = null;
        reject(request.error);
      };
    }));

  return {
    // One deadline for opening and the step itself: whoever waits (signing out, the composer) waits that long at most.
    run: <R>(act: (state: DeviceState<T>) => R, only?: string) =>
      within(
        open().then<R>((db) => new Promise<R>((resolve, reject) => {
          const tx = db.transaction(STORE, "readwrite");
          const store = tx.objectStore(STORE);
          const range = only === undefined ? null : IDBKeyRange.only(only);
          const keys = store.getAllKeys(range);
          const values = store.getAll(range);
          // With `only`, the session is a second read; requests answer in the order they were made.
          const record = only === undefined ? null : store.get(SESSION);
          let result: R;
          (record ?? values).onsuccess = () => {
            const before = new Map(keys.result.map((key, i) => [String(key), values.result[i] as unknown]));
            const session = ((record ? record.result : before.get(SESSION)) as DeviceSession | undefined) ?? { holder: null, epoch: "", ends: 0 };
            before.delete(SESSION);
            let emptied = false;
            const state: DeviceState<T> = {
              session,
              drafts: new Map(before as Map<string, StoredDraft<T>>),
              clear() {
                emptied = true;
                store.clear();
                before.clear();
                state.drafts.clear();
              },
            };
            try {
              result = act(state);
              if (emptied || state.session !== session) store.put(state.session, SESSION);
              for (const key of before.keys()) if (!state.drafts.has(key)) store.delete(key);
              for (const [key, value] of state.drafts) if (before.get(key) !== value) store.put(value, key);
              // Asked to now, so it lands although the page is closing.
              tx.commit?.();
            } catch (error) {
              reject(error);
              tx.abort();
            }
          };
          tx.oncomplete = () => resolve(result);
          tx.onabort = tx.onerror = () => reject(tx.error);
        })),
      ),
  };
}

function within<R>(work: Promise<R>): Promise<R> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The draft store did not answer")), PATIENCE);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
