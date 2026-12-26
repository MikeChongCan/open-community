import { expect, test } from "bun:test";
import { fakeBrowser } from "./fake-browser";
import { openIn, UnrecordedSend } from "./post-draft";
import type { Post } from "./posts";
import { textToDoc } from "./richtext";

/* A device that fails, answers late, fills up or comes back: what is on it is never taken for what is on screen. */

type Browser = ReturnType<typeof fakeBrowser>;
type Tab = ReturnType<Browser["open"]>;

async function composer(browser: Browser, user = "user-a") {
  const tab = browser.open();
  await browser.run(tab.checkingSignIn()(user));
  await browser.run(tab.claimDraft("ann"));
  tab.writeDraft("ann", (d) => openIn(d, "s1"));
  await browser.settle();
  return tab;
}
const type = (tab: Tab, text: string) => tab.writeDraft("ann", (d) => ({ ...d, body: textToDoc(text) }));
const words = (draft: { body: unknown }) => JSON.stringify(draft.body).match(/"text":"([^"]*)"/)?.[1] ?? "";
const stored = (browser: Browser) => browser.onDevice().map(({ draft }) => words(draft)).sort();
const shown = (tab: Tab) => words(tab.readDraft("ann"));
const state = (tab: Tab) => tab.heldDraft("ann").save;
const broken = (browser: Browser) => (browser.disk.fault = () => "abort");
const healed = (browser: Browser) => ((browser.disk.fault = () => null), (browser.disk.full = false));

/** Two drafts on the device, the second on screen. */
async function two(browser: Browser) {
  const first = await composer(browser);
  type(first, "other");
  await browser.settle();
  const tab = await composer(browser);
  type(tab, "new");
  await browser.settle();
  first.close();
  await browser.run(tab.claimDraft("ann"));
  return tab;
}

test("a draft that cannot be written stays on screen when another is asked for, and can still be thrown away", async () => {
  const browser = fakeBrowser();
  const a = await two(browser);
  browser.disk.full = true;
  type(a, "important");
  await browser.settle();
  expect(state(a)).toBe("unsaved");
  const [other] = a.heldDraft("ann").others;
  expect(await browser.run(a.openOther("ann", other!.id))).toBe("unsaved");
  expect(shown(a)).toBe("important");
  expect(a.guarded()).toBe(true);
  // On purpose: nothing is asked of the device to throw it away, and then the other one opens.
  a.discardDraft("ann");
  await browser.settle();
  healed(browser);
  expect(await browser.run(a.openOther("ann", other!.id))).toBe("opened");
  expect(shown(a)).toBe("other");
});

test("an Undo over words the device has not got changes nothing", async () => {
  const browser = fakeBrowser();
  const a = await composer(browser);
  type(a, "First");
  const { undo } = a.discardDraft("ann");
  await browser.settle();
  broken(browser);
  type(a, "Second");
  expect(await browser.run(undo())).toBe("unsaved");
  expect(shown(a)).toBe("Second");
  healed(browser);
  await browser.run(undo());
  expect(shown(a)).toBe("First");
  expect(stored(browser)).toEqual(["First", "Second"]);
});

test("saved is said only of the words the device has, and writes are merged while one runs", async () => {
  const browser = fakeBrowser();
  const a = await composer(browser);
  let steps = 0;
  browser.disk.fault = () => (steps++, null);
  type(a, "v1");
  await browser.settle();
  expect(state(a)).toBe("saved");
  a.hold();
  steps = 0;
  for (const text of ["v2", "v3", "v4", "v5"]) {
    type(a, text);
    await browser.settle();
    expect(state(a)).toBe("saving");
  }
  expect(a.guarded()).toBe(true);
  a.release();
  await browser.settle();
  // The one that was running, and one with the newest words.
  expect(steps).toBe(2);
  expect(state(a)).toBe("saved");
  expect(stored(browser)).toEqual(["v5"]);
  expect(a.guarded()).toBe(false);
});

test("hiding or closing the page writes at once, without waiting for the write that runs", async () => {
  const browser = fakeBrowser();
  const a = await composer(browser);
  a.hold();
  type(a, "v1");
  await browser.settle();
  type(a, "v2");
  a.flush();
  await browser.settle();
  expect(stored(browser)).toEqual(["v2"]);
  a.close();
});

test("a failed write is tried again after a while, not in a loop, and on the next change", async () => {
  const browser = fakeBrowser();
  const a = await composer(browser);
  let steps = 0;
  browser.disk.fault = () => (steps++, "abort");
  type(a, "Words");
  await browser.settle();
  expect(steps).toBe(1);
  expect(state(a)).toBe("unsaved");
  await browser.elapse();
  expect(steps).toBe(2);
  healed(browser);
  await browser.elapse();
  expect(state(a)).toBe("saved");
  expect(stored(browser)).toEqual(["Words"]);
});

function server() {
  const keys: string[] = [];
  const answers: (() => void)[] = [];
  const send = (_: unknown, key: string) => new Promise<Post>((resolve) => (keys.push(key), answers.push(() => resolve({ id: key } as Post))));
  return { keys, answers, send };
}

test("a send whose key cannot be written removes the older copy first, so it cannot be sent twice", async () => {
  const browser = fakeBrowser();
  const api = server();
  const a = await composer(browser);
  type(a, "Once");
  await browser.settle();
  browser.disk.full = true;
  void a.sendDraft("ann", api.send);
  await browser.settle();
  expect(api.keys).toHaveLength(1);
  expect(stored(browser)).toEqual([]);
  expect(a.guarded()).toBe(true);
  a.close();
  healed(browser);
  const b = await composer(browser);
  expect(shown(b)).toBe("");
});

test("a send does not leave when the older copy can be neither updated nor removed", async () => {
  for (const fault of ["abort", "late"] as const) {
    const browser = fakeBrowser();
    const api = server();
    const a = await composer(browser);
    type(a, "Once");
    await browser.settle();
    browser.disk.fault = () => fault;
    await expect(browser.run(a.sendDraft("ann", api.send))).rejects.toThrow(UnrecordedSend);
    expect(api.keys).toEqual([]);
    expect(a.heldDraft("ann")).toMatchObject({ delivery: { state: "failed" }, draft: { unconfirmed: null } });
    expect(shown(a)).toBe("Once");
    // Pressed again once the device answers, it goes, with its key written.
    healed(browser);
    void a.sendDraft("ann", api.send);
    await browser.settle();
    expect(api.keys).toHaveLength(1);
    expect(browser.onDevice()[0]!.draft.unconfirmed).toBe(api.keys[0]!);
  }
});

test("on a full disk, which still removes, a draft that was never written is sent", async () => {
  const browser = fakeBrowser();
  const api = server();
  const a = await composer(browser);
  browser.disk.full = true;
  type(a, "Never written");
  void a.sendDraft("ann", api.send);
  await browser.settle();
  expect(api.keys).toHaveLength(1);
  expect(stored(browser)).toEqual([]);
});

test("a sign-out the device did not take is finished before anything is restored", async () => {
  for (const fault of ["abort", "late"] as const) {
    const browser = fakeBrowser();
    const a = await composer(browser);
    type(a, "private");
    await browser.settle();
    browser.disk.fault = () => fault;
    expect(await browser.run(a.forgetDrafts())).toBe(true);
    a.close();
    healed(browser);
    const b = await composer(browser);
    expect(shown(b)).toBe("");
    expect(stored(browser)).toEqual([]);
  }
});

test("another tab's write and a clear that lands late do not cross into the next session", async () => {
  const browser = fakeBrowser();
  const a = await composer(browser);
  const b = await composer(browser);
  type(b, "Old session");
  await browser.settle();
  // The clear is given up on and still waits its turn; the next session starts behind it.
  browser.disk.fault = () => "late";
  b.hold();
  void a.forgetDrafts();
  browser.disk.fault = () => null;
  const c = await composer(browser);
  type(c, "New session");
  type(b, "Old again");
  b.release();
  await browser.settle();
  expect(stored(browser)).toEqual(["New session"]);
  expect(b.left()).toBe(1);
});

test("signing out says when it could neither clear the device nor note that it has to", async () => {
  const browser = fakeBrowser();
  const a = await composer(browser);
  type(a, "private");
  await browser.settle();
  browser.local.broken = true;
  broken(browser);
  expect(await browser.run(a.forgetDrafts())).toBe(false);
  // One of the two is enough.
  healed(browser);
  const b = await composer(browser);
  broken(browser);
  browser.local.broken = false;
  expect(await browser.run(b.forgetDrafts())).toBe(true);
  healed(browser);
  const c = await composer(browser);
  browser.local.broken = true;
  expect(await browser.run(c.forgetDrafts())).toBe(true);
  expect(stored(browser)).toEqual([]);
});

test("a device that fails while the tab learns its session is asked again, and keeps what was written", async () => {
  const browser = fakeBrowser();
  broken(browser);
  const a = browser.open();
  await browser.run(a.checkingSignIn()("user-a"));
  await browser.run(a.claimDraft("ann"));
  type(a, "Early");
  await browser.settle();
  expect(state(a)).toBe("unsaved");
  healed(browser);
  await browser.elapse();
  expect(shown(a)).toBe("Early");
  expect(state(a)).toBe("saved");
  expect(stored(browser)).toEqual(["Early"]);
});

test("words typed while another draft is still being read are not replaced by it", async () => {
  for (let seed = 1; seed <= 40; seed++) {
    const browser = fakeBrowser(seed);
    const writer = await composer(browser);
    type(writer, "Left behind");
    await browser.settle();
    writer.close();
    const a = browser.open();
    await browser.run(a.checkingSignIn()("user-a"));
    const claiming = a.claimDraft("ann");
    for (let n = browser.pick(12); n > 0; n--) {
      await new Promise((resolve) => setImmediate(resolve));
      browser.step();
    }
    const early = shown(a) === "";
    if (early) type(a, "Typed meanwhile");
    await browser.run(claiming);
    expect(shown(a)).toBe(early ? "Typed meanwhile" : "Left behind");
    expect(stored(browser)).toEqual(early ? ["Left behind", "Typed meanwhile"] : ["Left behind"]);
  }
});

test("a draft thrown away while the device fails stays thrown away, although the tab is closed", async () => {
  const browser = fakeBrowser();
  const tab = await composer(browser);
  type(tab, "regret");
  await browser.settle();
  broken(browser);
  tab.discardDraft("ann");
  await browser.settle();
  tab.close();
  expect(stored(browser)).toEqual(["regret"]);
  healed(browser);
  const next = await composer(browser);
  expect(shown(next)).toBe("");
  expect(next.heldDraft("ann").others).toEqual([]);
  expect(stored(browser)).toEqual([]);
});

test("what is written after a discard the device has not obeyed is not thrown away with it", async () => {
  const browser = fakeBrowser();
  const tab = await composer(browser);
  type(tab, "regret");
  await browser.settle();
  broken(browser);
  tab.discardDraft("ann");
  type(tab, "after");
  await browser.settle();
  healed(browser);
  await browser.elapse();
  // The composer opening again reads what waits, which does what is owed.
  await browser.run(tab.claimDraft("ann"));
  expect(stored(browser)).toEqual(["after"]);
  expect(shown(tab)).toBe("after");
  expect(tab.heldDraft("ann").others).toEqual([]);
});

/** A draft on the device, thrown away where the discard cannot be noted; `certain` is what the member is then told. */
async function unnoted(browser: Browser) {
  const tab = await composer(browser);
  type(tab, "regret");
  await browser.settle();
  browser.local.broken = true;
  return tab;
}

test("a discard that can be neither done nor noted says so, and Undo still works", async () => {
  const browser = fakeBrowser();
  const tab = await unnoted(browser);
  broken(browser);
  const { undo, certain } = tab.discardDraft("ann");
  expect(shown(tab)).toBe("");
  expect(await browser.run(certain)).toBe(false);
  await browser.run(undo());
  expect(shown(tab)).toBe("regret");
});

test("a discard is certain when the device removes the copy, or the note is written", async () => {
  const browser = fakeBrowser();
  const removed = await unnoted(browser);
  expect(await browser.run(removed.discardDraft("ann").certain)).toBe(true);
  expect(stored(browser)).toEqual([]);
  browser.local.broken = false;
  type(removed, "again");
  await browser.settle();
  broken(browser);
  expect(await browser.run(removed.discardDraft("ann").certain)).toBe(true);
});

test("a slow device does not hold up a discard, and answers when it knows", async () => {
  for (const fails of [false, true]) {
    const browser = fakeBrowser();
    const tab = await unnoted(browser);
    tab.hold();
    if (fails) browser.disk.fault = () => "late";
    let answer: boolean | null = null;
    void tab.discardDraft("ann").certain.then((sure) => (answer = sure));
    expect(shown(tab)).toBe("");
    await browser.settle();
    expect(answer).toBeNull();
    tab.release();
    await browser.settle();
    expect<boolean | null>(answer).toBe(!fails);
  }
});

test("a discard taken back before the device answers has nothing to warn of", async () => {
  const browser = fakeBrowser();
  const tab = await unnoted(browser);
  tab.hold();
  broken(browser);
  const { undo, certain } = tab.discardDraft("ann");
  await undo();
  tab.release();
  expect(await browser.run(certain)).toBe(true);
  expect(shown(tab)).toBe("regret");
});
