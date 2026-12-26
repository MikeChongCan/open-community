import { expect, test } from "bun:test";
import { fakeBrowser } from "./fake-browser";
import { KEPT_AT_MOST, KEPT_FOR } from "./post-draft";
import type { Post } from "./posts";
import { textToDoc } from "./richtext";

type Browser = ReturnType<typeof fakeBrowser>;
type Tab = ReturnType<Browser["open"]>;

async function tab(browser: Browser, user = "user-a", storage?: Map<string, string>) {
  const opened = browser.open(storage);
  await browser.run(opened.checkingSignIn()(user));
  return opened;
}
/** The composer of `ann` shown in `tab`, opened from the space `from`. */
async function compose(browser: Browser, it: Tab, from: string | null = null) {
  await browser.run(it.claimDraft("ann"));
  it.writeDraft("ann", (d) => it_openIn(d, from));
  await browser.settle();
}
const { openIn: it_openIn } = await import("./post-draft");
const type = (it: Tab, text: string) => it.writeDraft("ann", (d) => ({ ...d, body: textToDoc(text) }));
const words = (draft: { body: unknown }) => JSON.stringify(draft.body).match(/"text":"([^"]*)"/)?.[1] ?? "";
const stored = (browser: Browser) => browser.onDevice().map(({ draft }) => words(draft)).sort();
const shown = (it: Tab) => words(it.readDraft("ann"));

/** A server that saves one post per key, and answers when told to. */
function server() {
  const saved = new Map<string, Post>();
  const keys: string[] = [];
  const answers: (() => void)[] = [];
  const send = (_: unknown, key: string) =>
    new Promise<Post>((resolve) => {
      keys.push(key);
      const post = saved.get(key) ?? saved.set(key, { id: `post-${saved.size + 1}` } as Post).get(key)!;
      answers.push(() => resolve(post));
    });
  return { saved, keys, answers, send };
}

test("opening the composer in another tab does not move the post being written", async () => {
  const browser = fakeBrowser();
  const a = await tab(browser);
  await compose(browser, a, "staff");
  type(a, "Staff only");
  await browser.settle();
  const b = await tab(browser);
  await compose(browser, b, "general");
  expect(a.readDraft("ann").spaceId).toBe("staff");
  // The other tab starts blank, for the space it was opened from, and says where the draft is.
  expect(shown(b)).toBe("");
  expect(b.readDraft("ann").spaceId).toBe("general");
  expect(b.heldDraft("ann")).toMatchObject({ elsewhere: true, others: [] });
});

test("a draft with something in it keeps its space when the composer is opened elsewhere; an empty one follows", async () => {
  const browser = fakeBrowser();
  const a = await tab(browser);
  await compose(browser, a, "staff");
  await compose(browser, a, "general");
  expect(a.readDraft("ann").spaceId).toBe("general");
  type(a, "Words");
  await compose(browser, a, "staff");
  await compose(browser, a, null);
  expect(a.readDraft("ann").spaceId).toBe("general");
});

test("a late answer removes only its own draft, never what another tab wrote meanwhile", async () => {
  const browser = fakeBrowser();
  const api = server();
  const a = await tab(browser);
  await compose(browser, a, "s1");
  type(a, "Old post");
  await browser.settle();
  const b = await tab(browser);
  await compose(browser, b, "s1");
  const sending = a.sendDraft("ann", api.send);
  await browser.settle();
  b.hold();
  type(b, "Newer words");
  api.answers[0]!();
  expect((await browser.run(sending))?.cleared).toBe(true);
  b.release();
  await browser.settle();
  expect(stored(browser)).toEqual(["Newer words"]);
  expect(shown(b)).toBe("Newer words");
  expect(b.heldDraft("ann").save).toBe("saved");
});

test("two tabs cannot post one draft twice: only one of them has it", async () => {
  const browser = fakeBrowser();
  const api = server();
  const a = await tab(browser);
  await compose(browser, a, "s1");
  type(a, "Only once");
  await browser.settle();
  const b = await tab(browser);
  await compose(browser, b, "s1");
  void a.sendDraft("ann", api.send);
  void b.sendDraft("ann", api.send);
  await browser.settle();
  expect(api.keys).toHaveLength(2);
  // The second tab's is its own blank draft, which the composer does not offer to send.
  expect(shown(b)).toBe("");
});

test("closing a tab in the middle of a send: whoever takes the draft over sends it with the same key", async () => {
  const browser = fakeBrowser();
  const api = server();
  const a = await tab(browser);
  await compose(browser, a, "s1");
  type(a, "Only once");
  void a.sendDraft("ann", api.send);
  await browser.settle();
  a.close();
  const b = await tab(browser);
  await compose(browser, b);
  expect(shown(b)).toBe("Only once");
  expect(b.readDraft("ann").unconfirmed).toBe(api.keys[0]!);
  const again = b.sendDraft("ann", api.send);
  await browser.settle();
  api.answers[1]!();
  expect((await browser.run(again))?.cleared).toBe(true);
  expect(api.saved.size).toBe(1);
  expect(stored(browser)).toEqual([]);
});

test("nothing leaves for the server before its key is written down", async () => {
  const browser = fakeBrowser();
  const api = server();
  const a = await tab(browser);
  await compose(browser, a, "s1");
  type(a, "Once");
  await browser.settle();
  a.hold();
  void a.sendDraft("ann", api.send);
  await browser.settle();
  expect(api.keys).toEqual([]);
  a.release();
  await browser.settle();
  expect(browser.onDevice()[0]!.draft.unconfirmed).toBe(api.keys[0]!);
});

test("signing out leaves nothing, although another tab goes on typing before it hears", async () => {
  const browser = fakeBrowser();
  const a = await tab(browser);
  const b = await tab(browser);
  await compose(browser, b, "s1");
  type(b, "Private words");
  await browser.settle();
  const upload = b.startUpload("ann");
  b.hold();
  type(b, "Typed while signing out");
  await browser.run(a.forgetDrafts());
  type(b, "Typed before hearing");
  b.release();
  await browser.settle();
  expect(stored(browser)).toEqual([]);
  expect(shown(b)).toBe("");
  expect(b.left()).toBe(1);
  expect(upload()).toBe(false);
  type(b, "Typed after");
  await browser.settle();
  expect(stored(browser)).toEqual([]);
});

test("nor after somebody signs in again, and the late tab does not send into the new session", async () => {
  const browser = fakeBrowser();
  const api = server();
  const a = await tab(browser);
  const b = await tab(browser);
  await compose(browser, b, "s1");
  type(b, "Private words");
  await browser.settle();
  b.hold();
  await browser.run(a.forgetDrafts());
  await browser.run(a.checkingSignIn()("user-a"));
  type(b, "From the session that ended");
  const sending = b.sendDraft("ann", api.send);
  b.release();
  await browser.settle();
  expect(await sending).toBeUndefined();
  expect(api.keys).toEqual([]);
  expect(stored(browser)).toEqual([]);
});

test("a tab that asked who is signed in before the sign-out cannot bring that sign-in back", async () => {
  const browser = fakeBrowser();
  const a = await tab(browser);
  const b = browser.open();
  const answer = b.checkingSignIn();
  await browser.settle();
  // The server said who it is; the tab hears after the sign-out.
  await browser.run(a.forgetDrafts());
  void answer("user-a");
  await browser.settle();
  type(b, "After the sign-out");
  await browser.settle();
  expect(stored(browser)).toEqual([]);
  expect(b.left()).toBe(1);
});

test("another account signing in removes the drafts of the one before", async () => {
  const browser = fakeBrowser();
  const a = await tab(browser);
  await compose(browser, a, "s1");
  type(a, "A's words");
  await browser.settle();
  await tab(browser, "user-b");
  expect(stored(browser)).toEqual([]);
  expect(shown(a)).toBe("");
  expect(a.left()).toBe(1);
});

test("an Undo left on screen writes nothing once the session is over", async () => {
  const browser = fakeBrowser();
  const a = await tab(browser);
  await compose(browser, a, "s1");
  type(a, "Thrown away");
  const { undo } = a.discardDraft("ann");
  await browser.run(a.forgetDrafts());
  await browser.run(a.checkingSignIn()("user-b"));
  expect(await undo()).toBeNull();
  await browser.settle();
  expect(stored(browser)).toEqual([]);
});

test("a reload keeps its draft, and a duplicated tab does not get it", async () => {
  const browser = fakeBrowser();
  const a = await tab(browser);
  await compose(browser, a, "s1");
  type(a, "Mine");
  await browser.settle();
  const duplicate = await tab(browser, "user-a", a.storage());
  await compose(browser, duplicate);
  expect(shown(duplicate)).toBe("");
  expect(duplicate.heldDraft("ann").elsewhere).toBe(true);

  const storage = a.storage();
  a.close();
  const reloaded = await tab(browser, "user-a", storage);
  // Held again before the composer is opened, so no other tab takes it in between.
  const other = await tab(browser);
  await compose(browser, other);
  expect(shown(other)).toBe("");
  await compose(browser, reloaded);
  expect(shown(reloaded)).toBe("Mine");
});

test("the newest orphan is taken over, the others stay findable, and switching keeps the one left", async () => {
  const browser = fakeBrowser();
  const writers = [await tab(browser), await tab(browser)];
  for (const [i, writer] of writers.entries()) {
    await compose(browser, writer, "s1");
    type(writer, `Draft ${i + 1}`);
    await browser.settle();
  }
  browser.age(browser.onDevice().find(({ draft }) => words(draft) === "Draft 1")!.key, 60_000);
  writers.forEach((w) => w.close());
  const c = await tab(browser);
  await compose(browser, c);
  expect(shown(c)).toBe("Draft 2");
  const [older] = c.heldDraft("ann").others;
  expect(words(older!.draft)).toBe("Draft 1");
  expect(await browser.run(c.openOther("ann", older!.id))).toBe("opened");
  expect(shown(c)).toBe("Draft 1");
  expect(c.heldDraft("ann").others.map((d) => words(d.draft))).toEqual(["Draft 2"]);
  expect(stored(browser)).toEqual(["Draft 1", "Draft 2"]);
});

test("two composers opening at once do not take the same draft", async () => {
  for (let seed = 1; seed <= 20; seed++) {
    const browser = fakeBrowser(seed);
    const writer = await tab(browser);
    await compose(browser, writer, "s1");
    type(writer, "One");
    await browser.settle();
    writer.close();
    const [b, c] = [await tab(browser), await tab(browser)];
    await browser.run(Promise.all([b.claimDraft("ann"), c.claimDraft("ann")]));
    expect([shown(b), shown(c)].sort()).toEqual(["", "One"]);
  }
});

test("putting a discarded draft back over another one keeps both", async () => {
  const browser = fakeBrowser();
  const a = await tab(browser);
  await compose(browser, a, "s1");
  type(a, "First");
  const { undo } = a.discardDraft("ann");
  type(a, "Second");
  await browser.settle();
  await browser.run(undo());
  expect(shown(a)).toBe("First");
  expect(stored(browser)).toEqual(["First", "Second"]);
});

test("old drafts and more than a handful are removed, but never one a tab holds", async () => {
  const browser = fakeBrowser();
  const writers: Tab[] = [];
  for (let i = 0; i < KEPT_AT_MOST + 3; i++) {
    const writer = await tab(browser);
    writers.push(writer);
    await browser.run(writer.claimDraft("ann"));
    // Each holds its own: nothing to take over yet.
    type(writer, `Draft ${i}`);
    await browser.settle();
  }
  for (const [i, { key }] of browser.onDevice().entries()) browser.age(key, i < 2 ? KEPT_FOR + 1000 : (100 - i) * 1000);
  const [oldButHeld] = writers;
  writers.slice(1).forEach((w) => w.close());
  const c = await tab(browser);
  await compose(browser, c);
  const left = stored(browser);
  expect(left).toContain("Draft 0");
  expect(left).not.toContain("Draft 1");
  expect(left).toHaveLength(KEPT_AT_MOST + 1);
  expect(shown(oldButHeld!)).toBe("Draft 0");
});

test("without locks or storage the draft stays in memory and says so", async () => {
  const browser = fakeBrowser();
  for (const offline of [{ locks: null }, { device: null }]) {
    const a = browser.open(undefined, offline);
    await browser.run(a.checkingSignIn()("user-a"));
    await browser.run(a.claimDraft("ann"));
    type(a, "In memory");
    await browser.settle();
    expect(shown(a)).toBe("In memory");
    expect(a.heldDraft("ann").save).toBe("unsaved");
    expect(browser.onDevice()).toEqual([]);
  }
});

/*
 * Random orders of everything a member can do in three tabs, on a device that turns steps down, gives up on them while
 * they still happen later, fills up and comes back, with a localStorage that can stop taking writes. A draft is named
 * by its title, and its body says in which session generation and when it was typed. Checked throughout:
 *
 * 1. "Saved" is never a lie: a tab that says so of a draft has exactly those words on the device.
 * 2. No words are lost without the member's act: what was typed last into a draft is, once the device is well again, on
 *    screen or on the device, unless it was thrown away, posted, signed out, or lost with a tab closed although the
 *    browser asked first.
 * 3. No two keys for one sent draft: the server never holds two posts of the same draft with the same words.
 * 4. Nothing of an ended session is restored: no tab that signs in again shows or finds words typed before a sign-out,
 *    except where the sign-out said it could not remove them.
 * 5. A discard is the member's decision: the draft is not shown or found again without their Undo, however the device
 *    behaves, unless the member was told that a copy stayed on the device, or closed the tab before it could know.
 */
async function interleave(seed: number) {
  const browser = fakeBrowser(seed);
  const api = server();
  const lost: (() => void)[] = [];
  const posted = new Map<string, Set<string>>();
  const send = (draft: { title: string; body: unknown }, key: string) =>
    new Promise<Post>((resolve, reject) => {
      // It arrives at once; the answer may come, or be lost on the way back.
      const identity = `${draft.title} ${words(draft)}`;
      posted.set(identity, (posted.get(identity) ?? new Set()).add(key));
      api.answers.push(() => resolve({ id: key } as Post));
      lost.push(() => reject(new Error("No network")));
    });
  /** Counts sign-outs. */
  let generation = 0;
  let out = false;
  /** A sign-out could neither clear the device nor note that it has to, and said so. */
  let told = false;
  let drafts = 0;
  /** The words typed last into each draft the member has not let go of. */
  const live = new Map<string, string>();
  /** The drafts thrown away, by title, and those of them the member was told may come back. */
  const thrown = new Set<string>();
  const warned = new Set<string>();
  /** Discards the device has not answered for yet, and the tab that would say so; a closed tab says nothing. */
  const unanswered = new Map<string, Tab>();
  const unheard = new Set<string>();
  const tabs = [browser.open(), browser.open(), browser.open()];
  const open = new Set(tabs);
  /** The generation each tab last signed in to. Words typed in a tab of an ended session go with it. */
  const signedIn = new Map<Tab, number>(tabs.map((t) => [t, 0]));
  /** The tabs that were told who is signed in: the composer opens in no other. */
  const known = new Set<Tab>(tabs);
  const signIn = (t: Tab) => {
    const answer = t.checkingSignIn();
    const asked = generation;
    return () => {
      known.add(t);
      // Signed in once the tab has made something of the answer; one given before a sign-out it has to turn down.
      void answer("user-a").then(() => asked === generation && signedIn.set(t, asked));
    };
  };
  const log: string[] = [];
  const fail = (what: string, detail: unknown) => {
    throw new Error(`seed ${seed}: ${what}: ${JSON.stringify(detail)}\n${log.join(" ")}`);
  };
  const generationOf = (text: string) => Number(text.slice(1).split(" ")[0]);

  const honest = () => {
    const device = browser.onDevice().map(({ draft }) => `${draft.title} ${words(draft)}`);
    for (const t of open) {
      const draft = t.readDraft("ann");
      if (thrown.has(draft.title) && !warned.has(draft.title) && !unheard.has(draft.title)) fail("a discarded draft is back on screen", draft.title);
      // A sign-out elsewhere that this tab has not heard of has removed its entry: that is that session's end.
      if (state(t) === "saved" && words(draft) && generationOf(words(draft)) === generation && !device.includes(`${draft.title} ${words(draft)}`)) fail("saved, but not on the device", words(draft));
    }
  };
  const state = (t: Tab) => t.heldDraft("ann").save;
  const uploads: (() => boolean)[] = [];
  const answers: (() => void)[] = [];

  for (const t of tabs) {
    await browser.run(t.checkingSignIn()("user-a"));
    await compose(browser, t, "s1");
  }
  for (let n = 0; n < 60; n++) {
    const list = [...open];
    const i = browser.pick(list.length);
    const it = list[i]!;
    // Opening another draft (10) is drawn more often: it needs a closed tab to have left one.
    const drawn = browser.pick(22);
    const act = drawn >= 18 ? (drawn >= 20 ? 10 : 13) : drawn;
    log.push(`${act}@${tabs.indexOf(it)}`);
    if (act <= 1 && known.has(it)) {
      const text = `g${generation} ${n}`;
      it.writeDraft("ann", (d) => ({ ...d, title: d.title || `d${++drafts}`, body: textToDoc(text) }));
      const { title } = it.readDraft("ann");
      if (!out && signedIn.get(it) === generation && title) live.set(title, text);
      else live.delete(title);
    } else if (act === 2 && shown(it)) {
      // The composer offers nothing to send of an empty draft.
      const { title } = it.readDraft("ann");
      const identity = `${title} ${shown(it)}`;
      void it.sendDraft("ann", send).then(
        (sent) => {
          if (sent?.cleared) live.delete(title);
          // Told it was posted, and left on screen (something was still uploading): sending it again is a second post on purpose.
          else if (sent) posted.delete(identity);
        },
        () => {},
      );
    } else if (act === 3) {
      lost.shift();
      api.answers.shift()?.();
    } else if (act === 4) {
      api.answers.shift();
      lost.shift()?.();
    } else if (act === 5) uploads.push(it.startUpload("ann"));
    else if (act === 6) uploads.shift()?.();
    else if (act === 7) it.hold();
    else if (act === 8) it.release();
    else if (act === 9) {
      // The disk and localStorage change their minds.
      const how = browser.pick(5);
      browser.disk.full = how === 4;
      browser.disk.fault = how === 0 || how === 4 ? () => null : how === 1 ? () => "abort" : how === 2 ? () => "late" : () => ([null, "abort", "late"] as const)[browser.pick(3)]!;
      browser.local.broken = browser.pick(6) === 0;
    } else if (act === 10) {
      const [other] = it.heldDraft("ann").others;
      if (other) void it.openOther("ann", other.id);
    } else if (act === 11) {
      const { title, body } = it.readDraft("ann");
      if (it.heldDraft("ann").delivery.state !== "sending" && !out) {
        const { undo, certain } = it.discardDraft("ann");
        unanswered.set(title, it);
        void certain.then((sure) => {
          unanswered.delete(title);
          if (!sure) warned.add(title);
        });
        if (title && words({ body })) live.delete(title);
        // A tab that has not heard its session ended throws nothing away.
        if (title && words({ body }) && it.readDraft("ann").title !== title) thrown.add(title);
        if (browser.pick(2)) {
          thrown.delete(title);
          void undo();
          // Over the blank draft left by discarding, an Undo is immediate.
          if (signedIn.get(it) === generation && title && words({ body }) && shown(it) === words({ body })) live.set(title, words({ body }));
        }
      }
    } else if (act === 12 && !out) {
      void it.claimDraft("ann");
    } else if (act === 13 && open.size > 1 && browser.pick(3) === 0) {
      // Closing: without being asked, nothing may be lost. Asked, leaving is the member's act.
      it.release();
      it.flush();
      if (it.guarded()) live.delete(it.readDraft("ann").title);
      it.close();
      open.delete(it);
      for (const [title, asker] of unanswered) if (asker === it) unheard.add(title);
      const next = browser.open();
      open.add(next);
      tabs.push(next);
      if (!out) signIn(next)();
    } else if (act === 14) {
      out = true;
      generation += 1;
      live.clear();
      it.release();
      let cleared: boolean | null = null;
      void it.forgetDrafts().then((ok) => (cleared = ok));
      while (cleared === null) await browser.settle();
      if (!cleared) told = true;
    } else if (act === 15 && out) {
      out = false;
      signIn(it)();
    } else if (act === 16 && !out) answers.push(signIn(it));
    else if (act === 17) {
      if (browser.pick(2)) answers.shift()?.();
      else await browser.elapse();
    }
    for (let k = browser.pick(4); k > 0; k--) browser.step();
    honest();
  }

  // The device is well again, and time passes until nothing is waited for.
  browser.disk.fault = () => null;
  browser.disk.full = false;
  browser.local.broken = false;
  for (const t of open) t.release();
  for (let k = 0; k < 4; k++) await browser.elapse();
  honest();
  const seen = new Set([...browser.onDevice().map(({ draft }) => `${draft.title} ${words(draft)}`), ...[...open].map((t) => `${t.readDraft("ann").title} ${shown(t)}`)]);
  if (!out) for (const [title, text] of live) if (!seen.has(`${title} ${text}`) && !posted.has(`${title} ${text}`) && !told) fail("words lost", `${title} ${text}`);
  for (const [identity, keys] of posted) if (keys.size > 1) fail("posted under two keys", identity);

  // Whoever comes next: a new tab, signed in.
  const next = browser.open();
  await browser.run(next.checkingSignIn()("user-a"));
  await compose(browser, next);
  await browser.elapse();
  honest();
  const back = [...browser.onDevice().map(({ draft }) => draft.title), next.readDraft("ann").title].filter((title) => thrown.has(title) && !warned.has(title) && !unheard.has(title));
  if (back.length) fail("a discarded draft came back", back);
  if (!told) {
    const old = [...browser.onDevice().map(({ draft }) => words(draft)), shown(next)].filter((text) => text && generationOf(text) !== generation);
    if (old.length) fail("restored after its session ended", old);
  }
}

test("no order of acts and device failures loses words, lies about saving, posts twice or restores an ended session", async () => {
  for (let seed = 1; seed <= Number(process.env.SEEDS ?? 20000); seed++) await interleave(seed);
}, 60_000);
