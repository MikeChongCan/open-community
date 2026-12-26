import type { DeviceSession, DeviceState, StoredDraft } from "./draft-device";
import { createPostDrafts, type DraftEnvironment, type PostDraft } from "./post-draft";

/*
 * One browser for tests, promising only what a real one does. A transaction is one step, and transactions happen in
 * the order they were created (IndexedDB promises that much), a lock has one holder, and each tab's requests arrive in
 * the order it made them. What a tab is told (a transaction's result, a lock grant, another tab's message) can be held
 * back, tabs overtake one another, and whatever a tab does next waits for what it was told.
 *
 * The device can fail: a step is turned down with nothing done ("abort"), or given up on by whoever waits while it
 * still happens later, in its turn ("late"), and a full disk takes removals but no entry.
 */
export type Fault = "abort" | "late" | null;

export function fakeBrowser(seed = 1) {
  let session: DeviceSession = { holder: null, epoch: "", ends: 0 };
  let drafts = new Map<string, StoredDraft<PostDraft>>();
  const tabs: FakeTab[] = [];
  /** Transactions created and not yet run, whoever asked. */
  const transactions: (() => void)[] = [];
  const locks = new Map<string, { holder: FakeTab | null; waiting: { tab: FakeTab; grant: () => void }[] }>();
  /** Retries asked for and not yet due. They happen when a test says time has passed. */
  const timers = new Set<() => void>();
  let random = seed;
  let clock = 0;
  const pick = (n: number) => (random = (random * 48271) % 2147483647) % n;
  /** How the device behaves, asked for every step; and whether it takes no new entry. */
  const disk = { fault: (): Fault => null, full: false };
  /** localStorage: kept apart from the drafts' store, and able to stop taking writes. */
  const local = { mark: null as string | null, broken: false, marks: 0, discards: new Set<string>() };

  type FakeTab = { queue: (() => void)[]; held: boolean; closed: boolean; guarded: boolean; storage: Map<string, string>; left: number; heard: (signedOut: boolean) => void };

  const lockOf = (name: string) => locks.get(name) ?? locks.set(name, { holder: null, waiting: [] }).get(name)!;
  const free = (name: string) => {
    const lock = lockOf(name);
    lock.holder = null;
    lock.waiting.shift()?.grant();
  };

  function step() {
    const ready: (() => void)[][] = tabs.filter((t) => !t.held && t.queue.length).map((t) => t.queue);
    if (transactions.length) ready.push(transactions);
    if (!ready.length) return false;
    ready[pick(ready.length)]!.shift()!();
    return true;
  }
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  /** Lets everything that is not held happen. */
  async function settle() {
    do await tick();
    while (step());
  }
  /** Lets things happen until `work` is done; it may wait for real time (a lock request that gives up). */
  async function run<T>(work: Promise<T>): Promise<T> {
    let done = false;
    const watched = work.finally(() => (done = true));
    watched.catch(() => {});
    while (!done) {
      await tick();
      if (!step() && !done) await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await settle();
    return watched;
  }
  /** The time of every retry asked for has come. */
  async function elapse() {
    for (const due of [...timers]) {
      timers.delete(due);
      due();
    }
    await settle();
  }

  function open(storage = new Map<string, string>(), offline: Partial<DraftEnvironment> = {}) {
    const tab: FakeTab = { queue: [], held: false, closed: false, guarded: false, storage, left: 0, heard: () => {} };
    tabs.push(tab);
    const ask = <T>(act: (answer: (value: T) => void) => void) => new Promise<T>((resolve) => tab.queue.push(() => act(resolve)));
    const env: DraftEnvironment = {
      device: {
        run: <R>(act: (state: DeviceState<PostDraft>) => R, only?: string) =>
          new Promise<R>((answer, reject) => {
            // A closed tab asks nothing more.
            if (tab.closed) return;
            const fault = disk.fault();
            const giveUp = () => tab.queue.push(() => reject(new Error("The draft store did not answer")));
            if (fault === "late") giveUp();
            transactions.push(() => {
              if (fault === "abort") return giveUp();
              const all = new Map(drafts);
              const read = only === undefined ? all : new Map([...all].filter(([key]) => key === only));
              let cleared = false;
              const state: DeviceState<PostDraft> = { session, drafts: new Map(read), clear: () => ((cleared = true), state.drafts.clear()) };
              const result = act(state);
              if (disk.full && [...state.drafts].some(([key, value]) => read.get(key) !== value)) {
                if (fault !== "late") giveUp();
                return;
              }
              if (cleared) all.clear();
              else for (const key of read.keys()) if (!state.drafts.has(key)) all.delete(key);
              for (const [key, value] of state.drafts) all.set(key, value);
              session = state.session;
              drafts = all;
              if (fault !== "late") tab.queue.push(() => answer(result));
            });
          }),
      },
      locks: {
        query: () => ask<LockManagerSnapshot>((answer) => answer({ held: [...locks].filter(([, l]) => l.holder).map(([name]) => ({ name })) })),
        request: ((name: string, options: LockOptions, granted: (lock: Lock | null) => unknown) =>
          new Promise<unknown>((resolve, reject) => {
            const lock = () => lockOf(name);
            const grant = () => {
              lock().holder = tab;
              // The grant reaches the tab when its queue says so.
              tab.queue.push(() => void Promise.resolve(granted({ name, mode: "exclusive" })).then((value) => (tab.queue.push(() => lock().holder === tab && free(name)), resolve(value))));
            };
            tab.queue.push(() => {
              if (!lock().holder) return grant();
              if (options.ifAvailable) return void Promise.resolve(granted(null)).then(resolve);
              const waiting = { tab, grant };
              lock().waiting.push(waiting);
              options.signal?.addEventListener("abort", () => {
                lock().waiting = lock().waiting.filter((w) => w !== waiting);
                reject(new DOMException("Gave up", "AbortError"));
              });
            });
          })) as unknown as LockManager["request"],
      },
      tab: { getItem: (key) => tab.storage.get(key) ?? null, setItem: (key, value) => void tab.storage.set(key, value) },
      channel: {
        // To the tabs that are there when it is sent, as a BroadcastChannel does.
        post: (signedOut) => {
          const there = tabs.filter((other) => other !== tab && !other.closed);
          tab.queue.push(() => there.forEach((other) => other.queue.push(() => other.heard(signedOut))));
        },
        listen: (heard) => (tab.heard = heard),
      },
      leave: () => tab.left++,
      signOuts: {
        read: () => local.mark,
        mark: () => {
          if (local.broken) return false;
          local.mark = `signed-out-${++local.marks}`;
          return true;
        },
      },
      discards: {
        has: (key) => local.discards.has(key),
        add: (key) => !local.broken && !!local.discards.add(key),
        forget: (key) => void local.discards.delete(key),
      },
      now: () => ++clock,
      later: (act) => {
        const due = () => void (tab.closed || act());
        timers.add(due);
        return () => void timers.delete(due);
      },
      guard: (atRisk) => void (tab.guarded = atRisk),
      ...offline,
    };
    const api = createPostDrafts(env);
    return {
      ...api,
      /** Nothing this tab asks or is told happens until it is released. */
      hold: () => void (tab.held = true),
      release: () => void (tab.held = false),
      /** How often the page was left because its session ended elsewhere. */
      left: () => tab.left,
      /** Whether closing the tab now asks first. */
      guarded: () => tab.guarded,
      /** Closes the tab: what it had already asked still happens, and its locks are freed. */
      close: () => {
        tab.closed = true;
        tab.held = false;
        for (const act of tab.queue.splice(0)) act();
        tab.queue = { push: () => 0, shift: () => undefined, splice: () => [], length: 0 } as never;
        for (const [name, lock] of locks) {
          lock.waiting = lock.waiting.filter((w) => w.tab !== tab);
          if (lock.holder === tab) free(name);
        }
      },
      /** What a reload, or a duplicate of this tab, starts with. */
      storage: () => new Map(tab.storage),
    };
  }

  return {
    open,
    step,
    settle,
    run,
    pick,
    elapse,
    disk,
    local,
    /** The drafts on the device, by `member/draft`. */
    onDevice: () => [...drafts].map(([key, { draft }]) => ({ key, draft })),
    /** Makes a stored draft as old as `ms`. */
    age: (key: string, ms: number) => void drafts.set(key, { ...drafts.get(key)!, updatedAt: Date.now() - ms }),
  };
}
