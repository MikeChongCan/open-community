import { isSentAndDeleted, withAttempt, type Attempt } from "@terminus/client";
import { indexedDbDevice, type DeviceState, type DraftDevice } from "@/lib/draft-device";
import { keyedStore } from "@/lib/keyed-store";
import { forgetMessages } from "@/lib/message-draft";
import { newKey } from "@/lib/new-key";
import { pollInput, type PollDraft } from "@/lib/poll-draft";
import { fromLocalInput, type Post } from "@/lib/posts";
import { EMPTY_DOC, isEmptyDoc, type Doc, type RichNode } from "@/lib/richtext";

/*
 * The posts a member has started and not published. A draft has an id and belongs to one tab at a time: the tab holds a
 * Web Lock named after it for as long as it edits it, so no other tab reads it into its editor, changes it or clears
 * it. A draft whose tab was closed is taken over by the next composer that asks. It is held outside the dialog, so
 * changing the space, closing the dialog or opening it from another page never loses what was written, and written to
 * this device under its own key, so a reload keeps it. How far sending it has come is held with it, so it cannot be
 * sent twice. Signing out removes all of them: every write names the session it began in and is refused after it.
 * A discard is the member's decision: where the device cannot act on it yet, it is noted and done before the entry is
 * ever read again.
 *
 * What is on screen and what is on the device are two things. Each held draft counts its versions and remembers the one
 * the device confirmed: it is "saved" only when they are the same, it is left (for another draft, or by closing the
 * page) only then, and it is sent only when the device has the key it goes with, or no copy at all.
 */

export type FilePurpose = "post_image" | "post_attachment" | "post_cover";
/** A file added to the draft, and the address it has in each space it was uploaded to. `file` is gone after a reload. */
export type DraftFile = { file?: File; urls: Record<string, string> };

export type PostDraft = {
  title: string;
  body: Doc;
  poll: PollDraft | null;
  coverUrl: string;
  /** Where it goes; null until that is known. A draft with something in it keeps it. */
  spaceId: string | null;
  /** Topics belong to one space: they count only while it is the chosen one. */
  topics: { spaceId: string; ids: string[] } | null;
  /** Set while the member is picking a time. */
  publishAt: string | null;
  /** By the address the body or cover holds. */
  files: Record<string, DraftFile>;
  /** What was sent of this draft without an answer that it arrived. It goes where the draft goes, so a retry is known as one. */
  attempts: Attempt[];
  /** The key of the attempt that may or may not have arrived: no answer came back. */
  unconfirmed: string | null;
};

export const EMPTY_DRAFT: PostDraft = { title: "", body: EMPTY_DOC, poll: null, coverUrl: "", spaceId: null, topics: null, publishAt: null, files: {}, attempts: [], unconfirmed: null };

/** The topics that go with the draft: those picked in the space it is for. */
export const topicsFor = ({ topics, spaceId }: Pick<PostDraft, "topics" | "spaceId">) => (topics && topics.spaceId === spaceId ? topics.ids : []);

export const isEmptyDraft = (d: PostDraft) => !d.title.trim() && isEmptyDoc(d.body) && !d.poll && !d.coverUrl;

/** Whether there is anything a later composer should find. */
const worthKeeping = (d: PostDraft) => !isEmptyDraft(d) || d.publishAt !== null || !!d.unconfirmed;

/** Where the draft stands with the server. `sent` is the post the draft became, or was before the member went on writing. */
export type Delivery = { state: "writing" } | { state: "sending" } | { state: "failed"; error: Error } | { state: "sent"; post: Post };

/**
 * The composer opened in the space `from`, or outside any. An empty draft goes where it is opened from. One with
 * something in it keeps its space: moving it is the member's press, never a side effect of opening the composer.
 */
export function openIn(draft: PostDraft, from: string | null): PostDraft {
  const spaceId = isEmptyDraft(draft) ? from : (draft.spaceId ?? from);
  return spaceId === draft.spaceId ? draft : { ...draft, spaceId };
}

const sameWords = (a: PostDraft, b: PostDraft) =>
  a.title === b.title && a.coverUrl === b.coverUrl && JSON.stringify([a.body, a.poll, a.topics]) === JSON.stringify([b.body, b.poll, b.topics]);

/** Sent not to be published now: kept as a draft, or published at a time. */
export type SendHow = { draft?: boolean; publishAt?: string };
export type SendKind = "publish" | "schedule" | "draft";

/** How `draft` is sent as `kind`. */
export const sendHow = (draft: PostDraft, kind: SendKind): SendHow =>
  kind === "draft" ? { draft: true } : kind === "schedule" ? { publishAt: fromLocalInput(draft.publishAt!) } : {};

/** What the rules of the space chosen for the draft allow. */
export type Place = { allowTitles: boolean; allowCover: boolean; topicRequired: boolean; canModerate: boolean; hasTopics: boolean; spaceId: string };

export type Blocker =
  | "uploading"
  | "space"
  | "scheduling"
  | "cannotSchedule"
  | "empty"
  | "title"
  | "cover"
  | "files"
  | "poll"
  | "pollClosed"
  | "pollBeforePublish"
  | "topic"
  | "noTime"
  | "pastTime";

/** The addresses of the text and cover whose file cannot be given to `spaceId`: added for another space before a reload. */
function unmovable({ body, coverUrl, files }: PostDraft, spaceId: string) {
  const urls = [coverUrl];
  const walk = (node: RichNode) => {
    if (node.type === "image") urls.push(String(node.attrs?.src));
    if (node.type === "file") urls.push(String(node.attrs?.url));
    node.content?.forEach(walk);
  };
  walk(body as RichNode);
  return urls.filter((url) => files[url] && !files[url].file && !files[url].urls[spaceId]);
}

/**
 * Why the draft cannot be sent as `kind` now, or null when it can. The one rule of every way to send it: whatever the
 * request would leave out (an unfinished poll, a title or cover the space has not) stops it instead.
 */
export function blockedBy(draft: PostDraft, kind: SendKind, { place, uploading, now }: { place: Place | null; uploading: boolean; now: number }): Blocker | null {
  if (uploading) return "uploading";
  // While a time is set, scheduling is the only way out.
  if (draft.publishAt !== null && kind !== "schedule") return "scheduling";
  if (isEmptyDoc(draft.body)) return "empty";
  if (!place) return "space";
  if (kind !== "publish" && !place.canModerate) return "cannotSchedule";
  if (draft.title.trim() && !place.allowTitles) return "title";
  if (draft.coverUrl && !place.allowCover) return "cover";
  if (unmovable(draft, place.spaceId).length) return "files";
  const poll = draft.poll && pollInput(draft.poll);
  if (draft.poll) {
    if (!poll) return "poll";
    if (poll.closesAt && Date.parse(poll.closesAt) <= now) return "pollClosed";
  }
  // A draft may wait for its topic; the server asks for it when the post goes out.
  if (kind !== "draft" && place.topicRequired && place.hasTopics && !topicsFor({ topics: draft.topics, spaceId: place.spaceId }).length) return "topic";
  if (kind === "schedule") {
    if (!draft.publishAt) return "noTime";
    const publishAt = Date.parse(fromLocalInput(draft.publishAt));
    if (publishAt <= now) return "pastTime";
    // Members could never vote: the post must be out before its poll closes.
    if (poll?.closesAt && Date.parse(poll.closesAt) <= publishAt) return "pollBeforePublish";
  }
  return null;
}

/** What is asked of the server, as the attempts compare it. */
const contentOf = (draft: PostDraft, how: SendHow) => {
  const { title, body, poll, coverUrl, spaceId } = draft;
  return { title, body, poll, coverUrl, spaceId, topics: topicsFor(draft), ...how };
};

/** After an attempt that got no answer: whether sending this way again is that same attempt, so it cannot post twice. */
export function isRetry(draft: PostDraft, how: SendHow) {
  const attempt = draft.attempts.find((a) => a.key === draft.unconfirmed);
  return attempt?.content === JSON.stringify(contentOf(draft, how));
}

const withoutAttempt = (draft: PostDraft, key: string): PostDraft => ({ ...draft, attempts: draft.attempts.filter((a) => a.key !== key) });

/** Whether this failure leaves open that the post was saved. */
function afterFailure(error: unknown, before: string | null, key: string) {
  const status = (error as { status?: number } | null)?.status;
  // Turned away at the door (signed out, too often): it says nothing about an earlier try.
  if (status === 401 || status === 429) return before;
  return status && status >= 400 && status < 500 ? null : key;
}

/** A draft on this device that no tab holds. */
export type OtherDraft = { id: string; updatedAt: number; draft: PostDraft };

/** "saving": the device is behind the screen. "unsaved": it cannot be written now (it is tried again). */
export type Save = "saved" | "saving" | "unsaved";

/** The send never left: the device keeps an older copy that could be sent a second time, and could not be changed. */
export class UnrecordedSend extends Error {
  constructor() {
    super("The draft store did not record the send");
  }
}

type Held = {
  draft: PostDraft;
  /** Changes when the draft is replaced rather than edited: the editor, which holds its own document, starts again. */
  edition: number;
  delivery: Delivery;
  /** The draft last thrown away, until it is put back or another post is sent. */
  discarded: PostDraft | null;
  /** Files of this draft still on their way. */
  uploads: number;
  /** Counts what was put into the draft from outside the editor on screen, which then has to start again. */
  arrivals: number;
  /** Counts the draft's changes, and says whether this one is on the device; null while nothing was written. */
  version: number;
  save: Save | null;
  /** Stored drafts that can be opened here. */
  others: OtherDraft[];
  /** A draft of this member is open in another tab. */
  elsewhere: boolean;
};

const NOTHING_HELD: Held = { draft: EMPTY_DRAFT, edition: 0, delivery: { state: "writing" }, discarded: null, uploads: 0, arrivals: 0, version: 0, save: null, others: [], elsewhere: false };

/** Nothing written yet, for the same space. */
const blank = ({ spaceId }: PostDraft): PostDraft => ({ ...EMPTY_DRAFT, spaceId });

/** A File cannot be written down; where it was uploaded to can. */
const written = (draft: PostDraft): PostDraft => ({ ...draft, files: Object.fromEntries(Object.entries(draft.files).map(([url, { urls }]) => [url, { urls: { ...urls } }])) });

/** A draft no tab holds is removed after this long, or once this many newer ones of its member wait. */
export const KEPT_FOR = 30 * 24 * 3_600_000;
export const KEPT_AT_MOST = 10;
/** How long a reloaded page waits for the page it replaces to let go of its draft. */
const HANDOVER = 500;
/** A write that failed is tried again after this long, twice as long each time, and never longer apart than a minute. */
const RETRY = 3_000;
const RETRY_AT_MOST = 60_000;

const LOCK = "terminus-post-draft:";
/** sessionStorage: the draft of each member this tab holds, for its reload. A duplicated tab copies it: the lock decides. */
const TAB = "terminus-post-draft-tab";

export type DraftEnvironment = {
  /** Null where nothing can be written down: drafts then live as long as the page. */
  device: DraftDevice<PostDraft> | null;
  locks: LockManager | null;
  tab: Pick<Storage, "getItem" | "setItem"> | null;
  /**
   * Says to the other tabs that a session ended, and whether by signing out. It mostly prompts them to look: the mark
   * and the device say whether it did; where the device cannot be asked, a sign-out is taken on its word.
   */
  channel: { post(signedOut: boolean): void; listen(heard: (signedOut: boolean) => void): void } | null;
  /** The session ended elsewhere: the page is left, so that nothing written in it stays on screen. */
  leave(): void;
  /**
   * The last sign-out, kept apart from the drafts' store: drafts the store still has from before it are owed removal,
   * however that sign-out went. `mark` returns false when it could not be written.
   */
  signOuts: { read(): string | null; mark(): boolean };
  /**
   * The entries thrown away that the device may still hold, noted apart from its store: owed removal like the drafts of
   * a sign-out. `add` returns false when the note could not be written.
   */
  discards: { has(key: string): boolean; add(key: string): boolean; forget(key: string): void };
  /** The time, to tell a session begun or ended before something from one after it. */
  now(): number;
  /** Runs `act` after `ms`, unless cancelled. */
  later(act: () => void, ms: number): () => void;
  /** Whether words are on screen that are not on the device: closing the page then asks first. */
  guard(atRisk: boolean): void;
};

/**
 * A draft this tab holds. `version` is the one on screen, `stored` the one the device confirmed (null: none), `copy` the
 * newest one the device may have an entry of (a write that timed out can still land). At most one write runs and one
 * waits, and both end before the lock is let go, so the next holder reads the last words.
 */
type Slot = {
  id: string;
  release: Promise<(() => void) | null>;
  version: number;
  stored: number | null;
  copy: number | null;
  failed: boolean;
  running: Promise<unknown>;
  waiting: Promise<unknown> | null;
  retry: { cancel: (() => void) | null; wait: number };
};

const newSlot = (id: string, release: Slot["release"], copy: number | null): Slot => ({ id, release, version: 0, stored: 0, copy, failed: false, running: release, waiting: null, retry: { cancel: null, wait: RETRY } });

export function createPostDrafts(env: DraftEnvironment) {
  const kept = env.device && env.locks ? { device: env.device, locks: env.locks } : null;
  const store = keyedStore<Held>(NOTHING_HELD);
  const slots = new Map<string, Slot>();
  const claiming = new Map<string, Promise<void>>();
  /** The user this tab is signed in as, and the device's epoch for that session once known. */
  let holder: string | null = null;
  let epoch: string | null = null;
  /** Counts the sessions that ended in this tab. Work started in an earlier one writes nothing. */
  let session = 0;
  /** Nobody is signed in: nothing is taken until somebody is. */
  let signedOut = false;
  let opening: Promise<void> = Promise.resolve();
  /** What the server last said: who is signed in, and what was known of sign-outs when it was asked. */
  let request: { userId: string; order: number; at: number; ends: Promise<number | null>; mark: string | null } | null = null;

  /** Removes what a sign-out left behind. Part of every step on the device, so nothing is read or written before it. */
  const settle = (state: DeviceState<PostDraft>) => {
    const mark = env.signOuts.read();
    if (!mark || state.session.cleared === mark) return;
    state.clear();
    state.session = { holder: null, epoch: newKey(), ends: state.session.ends + 1, cleared: mark };
  };
  /** Counts the times the server was asked. */
  let asks = 0;
  const run = <R>(act: (state: DeviceState<PostDraft>) => R, only?: string) => {
    let thrown: string[] = [];
    return env.device!.run((state) => {
      settle(state);
      thrown = [...state.drafts.keys()].filter(env.discards.has);
      for (const key of thrown) state.drafts.delete(key);
      return act(state);
    }, only).then((result) => {
      thrown.forEach(env.discards.forget);
      return result;
    });
  };

  const lock = (name: string, options: LockOptions) =>
    new Promise<(() => void) | null>((resolve) => {
      kept!.locks
        .request(LOCK + name, options, (granted) => {
          if (!granted) return resolve(null);
          return new Promise<void>((release) => resolve(release));
        })
        .catch(() => resolve(null));
    });

  const remembered = (): Record<string, string> => {
    try {
      return JSON.parse(env.tab?.getItem(TAB) ?? "{}") as Record<string, string>;
    } catch {
      return {};
    }
  };
  const remember = (owner: string, id: string | null) => {
    const all = remembered();
    if (id) all[owner] = id;
    else delete all[owner];
    try {
      env.tab?.setItem(TAB, JSON.stringify(all));
    } catch {
      // A reload then takes the draft over like any other closed tab's.
    }
  };

  /** Words on screen that closing the page would lose. */
  const atRisk = () => [...slots].some(([owner, slot]) => slot.stored !== slot.version && !isEmptyDraft(store.read(owner).draft));
  const view = (slot: Slot): Pick<Held, "version" | "save"> => ({
    version: slot.version,
    save: !kept ? "unsaved" : slot.stored === slot.version ? "saved" : slot.failed ? "unsaved" : "saving",
  });
  /** Says how the draft of `slot` stands, if it is still the one on screen. */
  function show(owner: string, slot: Slot) {
    if (slots.get(owner) !== slot) return;
    const now = view(slot);
    const held = store.read(owner);
    if (held.save !== now.save || held.version !== now.version) store.write(owner, (h) => ({ ...h, ...now }));
    env.guard(atRisk());
  }

  /** The drafts this tab is letting go of, done. */
  let letGo: Promise<unknown> = Promise.resolve();
  const drop = (owner: string) => {
    const slot = slots.get(owner);
    if (!slot) return;
    slots.delete(owner);
    slot.retry.cancel?.();
    letGo = Promise.all([letGo, Promise.all([slot.running, slot.waiting]).then(() => slot.release).then((release) => release?.())]);
  };

  const slotOf = (owner: string) => {
    let slot = slots.get(owner);
    if (!slot) {
      const id = newKey();
      // Asked for before anything is written under it, so no other tab can find it free.
      slot = newSlot(id, kept ? lock(`${owner}/${id}`, {}) : Promise.resolve(null), null);
      slots.set(owner, slot);
      remember(owner, id);
    }
    return slot;
  };

  /** Empties what this tab holds. The editions move on, so a file still on its way is dropped. */
  function end() {
    session += 1;
    epoch = null;
    for (const owner of store.keys()) {
      drop(owner);
      remember(owner, null);
      store.write(owner, (held) => ({ ...NOTHING_HELD, edition: held.edition + 1 }));
    }
    claiming.clear();
    forgetMessages();
    env.guard(false);
  }

  /** The session this tab was in is over on this device, because of another tab. */
  function over() {
    end();
    holder = null;
    signedOut = true;
    env.leave();
  }

  /** Looks whether the session ended elsewhere. */
  function heard(signedOutElsewhere = false) {
    const mine = epoch;
    if (!holder) return;
    if (!env.device || env.signOuts.read() !== request!.mark || (signedOutElsewhere && !mine)) return over();
    void run((state) => state.session.epoch)
      .then((now) => {
        if (mine && mine === epoch && now !== mine) over();
      })
      // A device that cannot say leaves the other tab's word for it.
      .catch(() => signedOutElsewhere && mine === epoch && over());
  }
  env.channel?.listen(heard);

  /** Tries again to learn the session on the device, when that failed before. */
  const rejoin = () => (opening = opening.then(() => (!epoch && holder ? join(request!) : undefined)).catch(() => {}));

  function failed(owner: string, slot: Slot) {
    if (slots.get(owner) !== slot) return;
    slot.failed = true;
    if (!slot.retry.cancel) {
      slot.retry.cancel = env.later(() => {
        slot.retry.cancel = null;
        void persist(owner);
      }, slot.retry.wait);
      slot.retry.wait = Math.min(slot.retry.wait * 2, RETRY_AT_MOST);
    }
    show(owner, slot);
  }

  /** One write of the draft as it is when this is called: its entry, or its removal once there is nothing to keep. */
  async function issue(owner: string, slot: Slot): Promise<void> {
    if (slots.get(owner) !== slot || slot.stored === slot.version) return;
    if (!epoch) await rejoin();
    if (slots.get(owner) !== slot) return;
    const mine = epoch;
    if (!mine) return failed(owner, slot);
    const { draft } = store.read(owner);
    const { version } = slot;
    const key = `${owner}/${slot.id}`;
    const entry = worthKeeping(draft) ? { updatedAt: Date.now(), draft: written(draft) } : null;
    if (entry) slot.copy = version;
    try {
      const inSession = await run((state) => {
        if (state.session.epoch !== mine) return false;
        if (entry) state.drafts.set(key, entry);
        else state.drafts.delete(key);
        return true;
      }, key);
      if (!inSession) return epoch === mine ? over() : undefined;
      slot.stored = Math.max(slot.stored ?? 0, version);
      if (!entry && slot.copy !== null && slot.copy < version) slot.copy = null;
      slot.failed = false;
      slot.retry.cancel?.();
      slot.retry = { cancel: null, wait: RETRY };
      show(owner, slot);
    } catch {
      failed(owner, slot);
    }
  }

  /** Writes the draft down: now, or right after the write that is running, with the words it has by then. */
  function persist(owner: string): Promise<unknown> {
    const slot = slotOf(owner);
    if (!kept) return Promise.resolve();
    return (slot.waiting ??= slot.running.then(() => {
      slot.waiting = null;
      return (slot.running = issue(owner, slot));
    }));
  }

  /** The page is being hidden or closed: what the device has not got yet is asked for at once, waiting for nothing. */
  function flush() {
    if (kept) for (const [owner, slot] of slots) slot.running = Promise.all([slot.running, issue(owner, slot)]);
    return atRisk();
  }

  /** The page is back (from the back-forward cache, or frozen): the session may have ended, and writes may work again. */
  function returned() {
    heard();
    for (const owner of slots.keys()) void persist(owner);
  }

  /** Whether the draft on screen can be left: the device has these words, or there are none to lose. */
  function safe(owner: string) {
    const slot = slots.get(owner);
    return !slot || slot.stored === slot.version || !worthKeeping(store.read(owner).draft);
  }

  /** Writes the draft on screen, and says whether it can be left. */
  async function secure(owner: string) {
    if (!kept) return safe(owner);
    do {
      if (slots.has(owner)) await persist(owner);
    } while (!safe(owner) && !slots.get(owner)!.failed);
    return safe(owner);
  }

  /** Changes what is held, and writes the draft down if that changed. */
  function write(owner: string, change: (held: Held) => Held): Promise<unknown> {
    if (signedOut) return Promise.resolve();
    const before = store.read(owner);
    const after = change(before);
    if (after === before) return Promise.resolve();
    if (after.draft === before.draft) {
      store.write(owner, () => after);
      return Promise.resolve();
    }
    const slot = slotOf(owner);
    slot.version += 1;
    store.write(owner, () => ({ ...after, ...view(slot) }));
    env.guard(atRisk());
    return persist(owner);
  }

  /** The member's stored drafts, newest first, with the old ones removed, and which of them a tab holds. Null: not read. */
  async function stored(owner: string): Promise<(OtherDraft & { taken: boolean })[] | null> {
    if (!kept || !epoch) return null;
    const mine = epoch;
    await letGo;
    const taken = new Set((await kept.locks.query()).held?.map((l) => l.name));
    const now = Date.now();
    const clean = (state: DeviceState<PostDraft>) => {
      const waiting = new Map<string, number>();
      const found: (OtherDraft & { taken: boolean })[] = [];
      for (const [key, { updatedAt, draft }] of [...state.drafts].sort(([, a], [, b]) => b.updatedAt - a.updatedAt)) {
        const [member, id] = key.split("/") as [string, string];
        const inUse = taken.has(LOCK + key);
        if (!inUse) {
          const newer = waiting.get(member) ?? 0;
          if (now - updatedAt > KEPT_FOR || newer >= KEPT_AT_MOST) {
            state.drafts.delete(key);
            continue;
          }
          waiting.set(member, newer + 1);
        }
        if (member === owner) found.push({ id, updatedAt, draft: { ...EMPTY_DRAFT, ...draft }, taken: inUse });
      }
      return found;
    };
    return run((state) => (state.session.epoch === mine ? clean(state) : null)).catch(() => null);
  }

  /**
   * Makes the stored draft `id` this tab's, unless another tab holds it or it is gone, or the one on screen cannot be
   * left ("unsaved"). `still` says whether it is still wanted once it has been read.
   */
  async function take(owner: string, id: string, still = () => true, options: LockOptions = { ifAvailable: true }): Promise<"opened" | "unsaved" | "unavailable"> {
    if (!kept || !epoch) return "unavailable";
    const mine = epoch;
    const started = session;
    const name = `${owner}/${id}`;
    const release = await lock(name, options);
    if (!release) return "unavailable";
    // Read once it is held: its last holder may have written after the list was made.
    const entry = await run((state) => (state.session.epoch === mine ? state.drafts.get(name) : undefined), name).catch(() => undefined);
    // Written while this was being read: that has to be on the device too.
    const left = !still() || safe(owner) || (await secure(owner));
    const busy = store.read(owner);
    if (!left || !entry || !still() || session !== started || busy.uploads || busy.delivery.state === "sending") {
      release();
      return left ? "unavailable" : "unsaved";
    }
    drop(owner);
    const slot = newSlot(id, Promise.resolve(release), 0);
    slots.set(owner, slot);
    remember(owner, id);
    store.write(owner, (held) => ({
      ...held,
      ...view(slot),
      draft: { ...EMPTY_DRAFT, ...entry.draft },
      edition: held.edition + 1,
      delivery: { state: "writing" },
      discarded: null,
    }));
    env.guard(atRisk());
    return "opened";
  }

  async function lookAround(owner: string) {
    const all = await stored(owner);
    if (!all) return;
    const found = all.filter((d) => d.id !== slots.get(owner)?.id);
    store.write(owner, (held) => ({ ...held, others: found.filter((d) => !d.taken).map(({ taken: _, ...d }) => d), elsewhere: found.some((d) => d.taken) }));
  }

  /** A reloaded page takes back the drafts it held. */
  async function reclaim() {
    for (const [owner, id] of Object.entries(remembered())) {
      if (slots.has(owner)) continue;
      if ((await take(owner, id, () => !slots.has(owner), { signal: AbortSignal.timeout(HANDOVER) })) !== "opened" && !slots.has(owner)) remember(owner, null);
    }
  }

  async function join({ userId, at, ends, mark }: NonNullable<typeof request>) {
    if (!env.device) return;
    const started = session;
    const before = await ends;
    const found = await run((state) => {
      // Signed out since the server was asked: its answer is about a session that is over. Asked inside the step, so no
      // sign-out comes between the question and the joining.
      if (env.signOuts.read() !== mark) return { over: true as const };
      const { holder: held, ends } = state.session;
      // Null: the count could not be read when the server was asked; the time of the sign-out says it then.
      const signedOutSince = before === null ? (state.session.ended ?? 0) >= at : before !== ends;
      if (held === userId) return { over: false as const, epoch: state.session.epoch, replaced: false, signedOutSince };
      if (signedOutSince) return { over: true as const };
      if (held !== null) state.clear();
      state.session = { ...state.session, holder: userId, epoch: newKey(), since: env.now(), ends: held === null ? ends : ends + 1 };
      return { over: false as const, epoch: state.session.epoch, replaced: held !== null, signedOutSince };
    }).catch(() => null);
    if (!found || started !== session) return;
    if (found.over) return over();
    // Signed out in another tab since this one last looked, or while it was asking: what is held here was that session's.
    if (found.signedOutSince || (epoch && epoch !== found.epoch)) end();
    const fresh = !epoch;
    epoch = found.epoch;
    if (found.replaced) env.channel?.post(false);
    if (!fresh) return;
    // Written before the session was known.
    for (const owner of store.keys()) if (worthKeeping(store.read(owner).draft)) void persist(owner);
    await reclaim();
  }

  /**
   * Call before asking the server who is signed in; the function returned takes the answer. A session can end without
   * signing out here (it expired, was revoked, or another account signed in over it): the drafts are kept for their
   * writer, and leave the device once somebody else arrives.
   */
  function checkingSignIn() {
    const mark = env.signOuts.read();
    const at = env.now();
    const order = ++asks;
    const ends = env.device ? run((state) => state.session.ends).catch(() => null) : Promise.resolve(null);
    const started = session;
    return (userId: string) => {
      // This tab signed out while the answer was on its way.
      if (started !== session && signedOut) return Promise.resolve();
      // An answer to an earlier question than one already answered says nothing newer.
      if (request && order < request.order) return opening;
      if (holder !== null && (holder !== userId || request!.mark !== env.signOuts.read())) end();
      holder = userId;
      signedOut = false;
      const asked = (request = { userId, order, at, ends, mark });
      // A browser whose storage or locks fail leaves the drafts in memory; it does not keep the composer shut.
      return (opening = opening.then(() => join(asked)).catch(() => {}));
    };
  }

  /**
   * Removes every draft, in memory and on this device: signing out leaves none behind for whoever comes next. Where the
   * device does not answer, the removal is owed and happens before anything is restored. False: it could be neither
   * done nor noted, so drafts may still be on this device.
   */
  async function forgetDrafts(): Promise<boolean> {
    const at = env.now();
    end();
    holder = null;
    signedOut = true;
    const marked = env.signOuts.mark();
    // With the mark written the other tabs can act on it at once; without, they ask the device, so it is told after.
    if (marked) env.channel?.post(true);
    const cleared = env.device
      ? await run((state) => {
          // With the mark written, `settle` has done it. Without it, this may land late: a session begun since is left alone.
          if (marked || (state.session.since ?? 0) > at) return;
          state.clear();
          state.session = { ...state.session, holder: null, epoch: newKey(), ends: state.session.ends + 1, ended: at };
        }).then(
          () => true,
          () => false,
        )
      : true;
    if (!marked) env.channel?.post(true);
    return marked || cleared;
  }

  /**
   * Before the composer shows: a tab with nothing written takes over the newest draft no living tab holds. The others
   * stay on the device, listed in `others`.
   */
  function claimDraft(owner: string): Promise<void> {
    let claim = claiming.get(owner);
    if (!claim) {
      claim = (async () => {
        await opening;
        if (!epoch) await rejoin();
        const blankHere = () => !worthKeeping(store.read(owner).draft);
        if (blankHere()) {
          for (const found of (await stored(owner)) ?? []) {
            // Written meanwhile: that is the draft now.
            if (!blankHere()) break;
            if (!found.taken && (await take(owner, found.id, blankHere)) === "opened") break;
          }
        }
        await lookAround(owner);
      })()
        .catch(() => {})
        .finally(() => claiming.delete(owner));
      claiming.set(owner, claim);
    }
    return claim;
  }

  /** Opens another stored draft here, once the one on screen is on the device, where any tab can open it. */
  async function openOther(owner: string, id: string) {
    const opened = (await secure(owner)) ? await take(owner, id) : "unsaved";
    await lookAround(owner);
    return opened;
  }

  // What a sign-out left owed is done at once, whether or not anybody signs in.
  if (env.device && env.signOuts.read()) void run(() => {}).catch(() => {});

  const readDraft = (owner: string) => store.read(owner).draft;

  /** Edits the draft. */
  const writeDraft = (owner: string, change: (draft: PostDraft) => PostDraft) => void write(owner, (held) => {
    const draft = change(held.draft);
    return draft === held.draft ? held : { ...held, draft };
  });

  /**
   * A file starts on its way into the draft on screen. The function returned is called once when it ends: it says whether
   * that draft is still there. A result for a draft that was sent, thrown away or replaced since is dropped.
   */
  function startUpload(owner: string): () => boolean {
    const { edition } = store.read(owner);
    void write(owner, (held) => ({ ...held, uploads: held.uploads + 1 }));
    return () => {
      if (store.read(owner).edition !== edition || signedOut) return false;
      void write(owner, (held) => ({ ...held, uploads: held.uploads - 1 }));
      return true;
    };
  }

  /** Puts an uploaded picture or file at the end of the text, when the editor it was added in is gone. */
  const placeUpload = (owner: string, node: RichNode) =>
    void write(owner, (held) => ({
      ...held,
      draft: { ...held.draft, body: { type: "doc", content: [...(isEmptyDoc(held.draft.body) ? [] : ((held.draft.body.content ?? []) as RichNode[])), node] } },
      arrivals: held.arrivals + 1,
    }));

  const busy = (owner: string) => store.read(owner).delivery.state === "sending" || signedOut;

  function swap(owner: string, draft: PostDraft, stays: boolean): PostDraft {
    const replaced = readDraft(owner);
    if (stays) drop(owner);
    void write(owner, (held) => ({
      ...held,
      draft,
      edition: held.edition + 1,
      uploads: 0,
      delivery: { state: "writing" },
      discarded: stays ? null : isEmptyDraft(replaced) ? (held.discarded === draft ? null : held.discarded) : replaced,
    }));
    if (stays) void lookAround(owner);
    return replaced;
  }

  /**
   * Puts another draft on screen. One with something in it that was there stays on the device as a draft of its own,
   * once the device has it: "unsaved", and nothing changes, while it has not. Where nothing can be written at all, it is
   * kept as the discarded one. Returns it, or null while a send is on its way.
   */
  async function replaceDraft(owner: string, draft: PostDraft): Promise<PostDraft | "unsaved" | null> {
    const started = session;
    const both = () => !!kept && !isEmptyDraft(readDraft(owner)) && !isEmptyDraft(draft);
    if (busy(owner)) return null;
    if (both() && !safe(owner) && !(await secure(owner))) return "unsaved";
    if (session !== started || busy(owner)) return null;
    return swap(owner, draft, both());
  }

  /**
   * Blanks the screen. An entry the device may have is noted as thrown away before anything else, so it stays thrown
   * away although the tab is closed before the device obeys; what is written next goes under a new one. Where even the
   * note fails, the removal is this tab's to try again, like any write. `certain` is false once it is known that neither
   * worked: the entry may come back.
   */
  function throwAway(owner: string) {
    const slot = slots.get(owner);
    const key = slot && `${owner}/${slot.id}`;
    const copied = !!kept && !!slot && slot.copy !== null;
    const noted = copied && env.discards.add(key!);
    if (noted) {
      drop(owner);
      void run(() => {}, key).then(
        () => env.discards.forget(key!),
        () => {},
      );
    }
    const thrown = swap(owner, blank(readDraft(owner)), false);
    if (!copied || noted) return { thrown, certain: Promise.resolve(true) };
    // The blank that is being written over the entry is what removes it.
    const { version } = slot;
    const certain = persist(owner).then(() => slot.copy === null || (slot.stored !== null && slot.stored >= version));
    return { thrown, certain };
  }

  /**
   * Throws the draft away, at once. `undo` puts it back, and returns what was on screen then; it returns null once the
   * session is over, so an Undo left on screen cannot write anything after signing out. `certain` answers when the device
   * has: false, the member is to be told that a copy stayed and may come back. After an Undo or the end of the session
   * there is nothing of the discard left to tell.
   */
  function discardDraft(owner: string) {
    const started = session;
    const gone = busy(owner) ? null : throwAway(owner);
    let undone = false;
    const undo = async () => {
      if (!gone || session !== started) return null;
      const replaced = await replaceDraft(owner, gone.thrown);
      undone ||= !!replaced && replaced !== "unsaved";
      return replaced;
    };
    const certain = (gone?.certain ?? Promise.resolve(true)).then((sure) => sure || undone || session !== started);
    return { undo, certain };
  }

  /** Forgets how the last delivery ended, once it no longer says anything about the draft on screen. */
  const settleDelivery = (owner: string, ended: "failed" | "sent") =>
    void write(owner, (held) => (held.delivery.state === ended ? { ...held, delivery: { state: "writing" } } : held));

  /**
   * Whether a send may leave: the device has the key it goes with (`writing`), or no copy of the draft that could be
   * sent again without it, the old one removed if need be.
   */
  async function record(owner: string, writing: Promise<unknown>) {
    const slot = slots.get(owner)!;
    const { version } = slot;
    await writing;
    if ((slot.stored !== null && slot.stored >= version) || slot.copy === null) return true;
    const mine = epoch;
    if (!mine || slots.get(owner) !== slot) return false;
    const key = `${owner}/${slot.id}`;
    const removed = await run((state) => {
      if (state.session.epoch !== mine) return false;
      state.drafts.delete(key);
      return true;
    }, key).catch(() => false);
    if (!removed) return false;
    slot.copy = null;
    slot.stored = null;
    show(owner, slot);
    return true;
  }

  /**
   * Sends the draft as it stands, with the key that makes sending it again safe (see `withAttempt`), and clears it unless
   * the member wrote more in the meantime (`cleared` says which). Returns nothing, and sends nothing, while the owner's
   * last one is still on its way. Returns nothing too once the session it was sent in has ended.
   */
  async function sendDraft(owner: string, send: (draft: PostDraft, clientKey: string) => Promise<Post>, how: SendHow = {}): Promise<{ post: Post; cleared: boolean } | undefined> {
    const { draft, delivery } = store.read(owner);
    if (delivery.state === "sending" || signedOut) return;
    const started = session;
    const attempts = withAttempt(draft.attempts, contentOf(draft, how), newKey);
    const { key } = attempts[attempts.length - 1]!;
    // Unconfirmed from the start, and written down before the request leaves: a tab closed now never hears the answer,
    // and whoever takes the draft over sends it with the same key.
    const writing = write(owner, (held) => ({ ...held, draft: { ...held.draft, attempts, unconfirmed: key }, delivery: { state: "sending" } }));
    const recorded = !kept || (await record(owner, writing));
    if (session !== started) return;
    if (!recorded) {
      const error = new UnrecordedSend();
      // Nothing left this page, so nothing new is unconfirmed.
      void write(owner, (held) => ({ ...held, draft: { ...held.draft, unconfirmed: draft.unconfirmed }, delivery: { state: "failed", error } }));
      throw error;
    }
    try {
      const post = await send(draft, key);
      if (session !== started) return;
      // A file still on its way was not part of what was sent.
      const cleared = sameWords(readDraft(owner), draft) && !store.read(owner).uploads;
      await write(owner, (held) => ({
        ...held,
        draft: cleared ? blank(held.draft) : { ...withoutAttempt(held.draft, key), unconfirmed: null },
        edition: cleared ? held.edition + 1 : held.edition,
        delivery: { state: "sent", post },
        discarded: null,
      }));
      return { post, cleared };
    } catch (error) {
      if (session !== started) return;
      await write(owner, (held) => ({
        ...held,
        draft: isSentAndDeleted(error)
          ? { ...withoutAttempt(held.draft, key), unconfirmed: null }
          : { ...held.draft, unconfirmed: afterFailure(error, draft.unconfirmed, key) },
        delivery: { state: "failed", error: error as Error },
      }));
      throw error;
    }
  }

  return {
    /** Whether drafts are written to this device at all. */
    keeps: !!kept,
    /** The draft of `owner` (the viewer's member id) and its delivery, live. */
    usePostDraft: store.use,
    heldDraft: store.read,
    readDraft,
    writeDraft,
    checkingSignIn,
    forgetDrafts,
    claimDraft,
    openOther,
    startUpload,
    placeUpload,
    replaceDraft,
    discardDraft,
    settleDelivery,
    sendDraft,
    flush,
    returned,
  };
}

const SIGNED_OUT = "terminus-post-drafts-signed-out";
/** localStorage: one item for each entry, so no tab's note writes over another's. */
const DISCARDED = "terminus-post-draft-discarded:";

/** The browser's own, where it has them; a missing one means drafts live in memory. */
function browser(): DraftEnvironment & { watch(drafts: { flush(): boolean; returned(): void }): void } {
  const reach = <T>(get: () => T | null | undefined) => {
    try {
      return get() ?? null;
    } catch {
      // Storage is blocked.
      return null;
    }
  };
  const page = typeof window === "undefined" ? null : window;
  const factory = reach(() => globalThis.indexedDB);
  const channel = reach(() => (page ? new BroadcastChannel("terminus-post-drafts") : null));
  let flush = () => false;
  const ask = (event: BeforeUnloadEvent) => {
    if (flush()) event.preventDefault();
  };
  let guarded = false;
  return {
    device: factory && indexedDbDevice<PostDraft>(factory),
    locks: reach(() => globalThis.navigator?.locks),
    tab: reach(() => globalThis.sessionStorage),
    channel: channel && {
      post: (signedOut) => channel.postMessage(signedOut ? "signed-out" : "replaced"),
      listen: (heard) => (channel.onmessage = (message) => heard(message.data === "signed-out")),
    },
    leave: () => globalThis.location?.reload(),
    signOuts: {
      read: () => reach(() => globalThis.localStorage.getItem(SIGNED_OUT)),
      mark: () => {
        try {
          globalThis.localStorage.setItem(SIGNED_OUT, newKey());
          return true;
        } catch {
          return false;
        }
      },
    },
    discards: {
      has: (key) => !!reach(() => globalThis.localStorage.getItem(DISCARDED + key)),
      add: (key) => {
        try {
          globalThis.localStorage.setItem(DISCARDED + key, "1");
          return true;
        } catch {
          return false;
        }
      },
      forget: (key) => void reach(() => globalThis.localStorage.removeItem(DISCARDED + key)),
    },
    now: Date.now,
    later: (act, ms) => {
      const timer = setTimeout(act, ms);
      return () => clearTimeout(timer);
    },
    // Only while there is something to lose: a page that always listens is kept out of some browsers' back-forward cache.
    guard: (atRisk) => {
      if (!page || atRisk === guarded) return;
      guarded = atRisk;
      if (atRisk) page.addEventListener("beforeunload", ask);
      else page.removeEventListener("beforeunload", ask);
    },
    watch(drafts) {
      if (!page) return;
      flush = drafts.flush;
      document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && drafts.flush());
      page.addEventListener("pagehide", () => drafts.flush());
      document.addEventListener("freeze", () => drafts.flush());
      document.addEventListener("resume", () => drafts.returned());
      page.addEventListener("pageshow", (event) => event.persisted && drafts.returned());
    },
  };
}

const environment = browser();
const drafts = createPostDrafts(environment);
environment.watch(drafts);

export const { keeps: keepsDrafts, usePostDraft, heldDraft, readDraft, writeDraft, checkingSignIn, forgetDrafts, claimDraft, openOther, startUpload, placeUpload, replaceDraft, discardDraft, settleDelivery, sendDraft } = drafts;

/** Remembers an uploaded file, so it can go with the draft to another space. */
export const rememberFile = (draft: PostDraft, url: string, file: File, spaceId: string): PostDraft => ({ ...draft, files: { ...draft.files, [url]: { file, urls: { [spaceId]: url } } } });

/**
 * The body and cover with every file of the draft held by `spaceId`. A file follows the access rules of the space it
 * was uploaded to, so one added before the member changed their mind is uploaded again for the space they post in.
 */
export async function filesForSpace(
  { body, coverUrl, files }: Pick<PostDraft, "body" | "coverUrl" | "files">,
  spaceId: string,
  upload: (file: File, purpose: FilePurpose, spaceId: string) => Promise<string>,
): Promise<{ body: Doc; coverUrl: string }> {
  const moved = async (url: string, purpose: FilePurpose) => {
    const held = files[url];
    if (!held) return url;
    // `blockedBy` stops a send whose file is gone before it gets here.
    return (held.urls[spaceId] ??= await upload(held.file!, purpose, spaceId));
  };
  const walk = async (node: RichNode): Promise<RichNode> => {
    if (node.type === "image") return { ...node, attrs: { ...node.attrs, src: await moved(String(node.attrs?.src), "post_image") } };
    if (node.type === "file") return { ...node, attrs: { ...node.attrs, url: await moved(String(node.attrs?.url), "post_attachment") } };
    return node.content ? { ...node, content: await Promise.all(node.content.map(walk)) } : node;
  };
  return {
    body: { type: "doc", content: await Promise.all(((body.content ?? []) as RichNode[]).map(walk)) },
    coverUrl: coverUrl && (await moved(coverUrl, "post_cover")),
  };
}
