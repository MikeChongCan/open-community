import { expect, test } from "bun:test";
import type { Post } from "./posts";
import { fakeBrowser } from "./fake-browser";
import { blockedBy, discardDraft, EMPTY_DRAFT, filesForSpace, heldDraft, isRetry, openIn, placeUpload, startUpload, type Place, readDraft, rememberFile, replaceDraft, sendDraft, topicsFor, writeDraft, type FilePurpose, type PostDraft } from "./post-draft";
import { textToDoc } from "./richtext";

test("a draft is per member and survives until it is thrown away", () => {
  writeDraft("ana", (d) => ({ ...d, title: "Hello", spaceId: "s1" }));
  writeDraft("ana", (d) => ({ ...d, spaceId: "s2" }));
  expect(readDraft("ana").title).toBe("Hello");
  expect(readDraft("ben")).toBe(EMPTY_DRAFT);
  discardDraft("ana");
  expect(readDraft("ana")).toEqual({ ...EMPTY_DRAFT, spaceId: "s2" });
});

/** A server that answers when told to. */
function slowServer() {
  const sent: PostDraft[] = [];
  const keys: string[] = [];
  const answers: { ok: () => void; fail: (error?: Error) => void }[] = [];
  const send = (draft: PostDraft, key: string) => {
    sent.push(draft);
    keys.push(key);
    return new Promise<Post>((resolve, reject) => answers.push({ ok: () => resolve({ id: `p${sent.length}`, status: "published" } as Post), fail: (error = new Error("No network")) => reject(error) }));
  };
  return { sent, keys, answers, send };
}

/** A send starts once its key is written down, a turn later. */
const started = () => new Promise((resolve) => setImmediate(resolve));

test("a post on its way is not sent a second time, whoever asks", async () => {
  const { sent, answers, send } = slowServer();
  writeDraft("cai", (d) => ({ ...d, title: "Once", body: textToDoc("Only once") }));
  const first = sendDraft("cai", send);
  expect(await sendDraft("cai", send)).toBeUndefined();
  await started();
  expect(sent).toHaveLength(1);
  // Another member on the same device is not held up.
  writeDraft("dee", (d) => ({ ...d, title: "Mine" }));
  const other = sendDraft("dee", send);
  await started();
  expect(sent).toHaveLength(2);
  await started();
  answers.forEach((a) => a.ok());
  expect((await first)?.cleared).toBe(true);
  await other;
  expect(readDraft("cai").title).toBe("");
});

test("what was written while the post was on its way stays", async () => {
  const { answers, send } = slowServer();
  writeDraft("eve", (d) => ({ ...d, body: textToDoc("First") }));
  const first = sendDraft("eve", send);
  writeDraft("eve", (d) => ({ ...d, body: textToDoc("First, and more") }));
  await started();
  answers[0]!.ok();
  expect((await first)?.cleared).toBe(false);
  expect(readDraft("eve").body).toEqual(textToDoc("First, and more"));
});

test("choosing another space meanwhile is not something written: the sent draft still goes", async () => {
  const { answers, send } = slowServer();
  writeDraft("fay", (d) => ({ ...d, body: textToDoc("Hello"), spaceId: "s1" }));
  const first = sendDraft("fay", send);
  writeDraft("fay", (d) => ({ ...d, spaceId: "s2" }));
  await started();
  answers[0]!.ok();
  expect((await first)?.cleared).toBe(true);
  expect(readDraft("fay")).toEqual({ ...EMPTY_DRAFT, spaceId: "s2" });
});

test("a post that failed keeps its draft and can be sent again", async () => {
  const { sent, answers, send } = slowServer();
  writeDraft("gus", (d) => ({ ...d, title: "Again" }));
  const first = sendDraft("gus", send);
  await started();
  answers[0]!.fail();
  await expect(first).rejects.toThrow("No network");
  expect(readDraft("gus").title).toBe("Again");
  const second = sendDraft("gus", send);
  await started();
  answers[1]!.ok();
  await second;
  await started();
  expect(sent).toHaveLength(2);
});

test("undoing a discard brings everything back", async () => {
  const file = new File(["p"], "p.png", { type: "image/png" });
  const poll = { question: "Which?", options: ["a", "b"] } as unknown as PostDraft["poll"];
  writeDraft("hal", (d) => ({ ...rememberFile(d, "/files/c", file, "s1"), title: "T", body: textToDoc("B"), poll, coverUrl: "/files/c", spaceId: "s1", topics: { spaceId: "s1", ids: ["t"] } }));
  const before = readDraft("hal");
  const { undo } = discardDraft("hal");
  writeDraft("hal", (d) => ({ ...d, title: "Newer" }));
  const newer = (await undo()) as PostDraft;
  expect(readDraft("hal")).toEqual(before);
  expect(newer.title).toBe("Newer");
  expect(heldDraft("hal").discarded).toBe(newer);
});

test("a discarded draft waits until it is put back", () => {
  writeDraft("ivy", (d) => ({ ...d, title: "Oops" }));
  const oops = readDraft("ivy");
  discardDraft("ivy");
  expect(heldDraft("ivy").discarded).toBe(oops);
  void replaceDraft("ivy", oops);
  expect(heldDraft("ivy")).toMatchObject({ draft: oops, discarded: null });
});

test("an empty draft follows the composer; one with something in it keeps its space", () => {
  expect(openIn(EMPTY_DRAFT, "a").spaceId).toBe("a");
  expect(openIn(openIn(EMPTY_DRAFT, "a"), null).spaceId).toBeNull();
  const written = { ...EMPTY_DRAFT, title: "Words", spaceId: "a" };
  expect(openIn(written, "b")).toBe(written);
  expect(openIn(written, null)).toBe(written);
  // Never chosen yet: the space it is opened from is where it goes.
  expect(openIn({ ...written, spaceId: null }, "b").spaceId).toBe("b");
});

test("files added for one space are uploaded again for the space the post goes to, once", async () => {
  const picture = new File(["p"], "p.png", { type: "image/png" });
  const sheet = new File(["s"], "s.pdf", { type: "application/pdf" });
  let draft = rememberFile(EMPTY_DRAFT, "/files/p1", picture, "private");
  draft = rememberFile(draft, "/files/s1", sheet, "private");
  draft = rememberFile(draft, "/files/c1", picture, "private");
  draft = {
    ...draft,
    coverUrl: "/files/c1",
    body: {
      type: "doc",
      content: [
        { type: "image", attrs: { src: "/files/p1", alt: "p" } },
        { type: "file", attrs: { url: "/files/s1", name: "s.pdf" } },
        { type: "image", attrs: { src: "https://elsewhere.example/x.png" } },
      ],
    },
  };
  const uploads: [string, FilePurpose, string][] = [];
  const upload = async (file: File, purpose: FilePurpose, spaceId: string) => {
    uploads.push([file.name, purpose, spaceId]);
    return `/files/new-${uploads.length}`;
  };
  // Posting where they were uploaded keeps them.
  expect((await filesForSpace(draft, "private", upload)).body).toEqual(draft.body);
  expect(uploads).toEqual([]);
  const moved = await filesForSpace(draft, "open", upload);
  expect(uploads.map(([, purpose, space]) => [purpose, space]).sort()).toEqual([["post_attachment", "open"], ["post_cover", "open"], ["post_image", "open"]]);
  expect(JSON.stringify(moved)).not.toContain("/files/p1");
  expect(JSON.stringify(moved)).toContain("elsewhere.example");
  // A second try (the post was refused) uploads nothing again.
  await filesForSpace(draft, "open", upload);
  expect(uploads).toHaveLength(3);
});

/** Sends `owner`'s draft and lets the server fail to answer. */
async function lost(owner: string, server: ReturnType<typeof slowServer>, how = {}) {
  const sending = sendDraft(owner, server.send, how);
  await started();
  server.answers.at(-1)!.fail();
  await sending.catch(() => {});
  return server.keys.at(-1)!;
}

test("a retry carries the key of the first try, also from a draft that was closed, thrown away and brought back", async () => {
  const server = slowServer();
  writeDraft("jan", (d) => ({ ...d, title: "Hi", body: textToDoc("Hello"), spaceId: "s1" }));
  const first = await lost("jan", server);
  expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(await lost("jan", server)).toBe(first);
  writeDraft("jan", (d) => openIn(d, "s1"));
  expect(await lost("jan", server)).toBe(first);
  await discardDraft("jan").undo();
  expect(await lost("jan", server)).toBe(first);
});

test("anything changed since the failed try is sent with a new key, so it cannot be mistaken for the old words", async () => {
  const server = slowServer();
  writeDraft("kim", (d) => ({ ...d, title: "Hi", body: textToDoc("Hello"), spaceId: "s1", topics: { spaceId: "s1", ids: ["t1"] } }));
  const seen = new Set([await lost("kim", server)]);
  const changes: ((d: PostDraft) => PostDraft)[] = [
    (d) => ({ ...d, body: textToDoc("Hello again") }),
    (d) => ({ ...d, title: "Hey" }),
    (d) => ({ ...d, coverUrl: "/files/c" }),
    (d) => ({ ...d, poll: { question: "Which?", options: ["a", "b"] } as unknown as PostDraft["poll"] }),
    (d) => ({ ...d, topics: { spaceId: "s1", ids: ["t2"] } }),
    (d) => ({ ...d, spaceId: "s2" }),
  ];
  for (const [i, change] of changes.entries()) {
    writeDraft("kim", change);
    seen.add(await lost("kim", server));
    expect(seen.size).toBe(i + 2);
  }
  // Publishing what was to be a draft, or at another time, is something else to ask for.
  for (const how of [{ draft: true }, { publishAt: "2030-01-01T00:00:00Z" }, { publishAt: "2030-01-02T00:00:00Z" }]) seen.add(await lost("kim", server, how));
  expect(seen.size).toBe(changes.length + 4);
});

test("words changed and changed back are the first try again", async () => {
  const server = slowServer();
  writeDraft("lee", (d) => ({ ...d, body: textToDoc("One") }));
  const first = await lost("lee", server);
  writeDraft("lee", (d) => ({ ...d, body: textToDoc("Two") }));
  await lost("lee", server);
  writeDraft("lee", (d) => ({ ...d, body: textToDoc("One") }));
  expect(await lost("lee", server)).toBe(first);
});

test("once a post is out, the same words again are a new post", async () => {
  const server = slowServer();
  const words = (d: PostDraft) => ({ ...d, body: textToDoc("Good morning"), spaceId: "s1" });
  writeDraft("mia", words);
  const first = sendDraft("mia", server.send);
  await started();
  server.answers[0]!.ok();
  await first;
  writeDraft("mia", words);
  expect(await lost("mia", server)).not.toBe(server.keys[0]);
});

test("a post that was sent and then deleted can be sent again, as a new one", async () => {
  const server = slowServer();
  writeDraft("ned", (d) => ({ ...d, body: textToDoc("Back again") }));
  const first = await lost("ned", server);
  const second = sendDraft("ned", server.send);
  await started();
  server.answers.at(-1)!.fail(Object.assign(new Error("Deleted since"), { data: { reason: "POST_ALREADY_SENT_DELETED" } }));
  await expect(second).rejects.toThrow("Deleted since");
  expect(server.keys.at(-1)).toBe(first);
  expect(heldDraft("ned").delivery).toMatchObject({ state: "failed" });
  expect(await lost("ned", server)).not.toBe(first);
});

test("topics count only in the space they were picked in", () => {
  const draft: PostDraft = { ...EMPTY_DRAFT, spaceId: "s1", topics: { spaceId: "s1", ids: ["t1"] } };
  expect(topicsFor(draft)).toEqual(["t1"]);
  expect(topicsFor({ ...draft, spaceId: "s2" })).toEqual([]);
  expect(topicsFor({ ...draft, spaceId: "s2" })).toEqual([]);
});

const place: Place = { allowTitles: true, allowCover: true, topicRequired: false, canModerate: true, hasTopics: false, spaceId: "s1" };
const written: PostDraft = { ...EMPTY_DRAFT, body: textToDoc("Words"), spaceId: "s1" };
const now = Date.parse("2026-12-24T12:00:00Z");
const ctx = { place, uploading: false, now };
const halfPoll = { question: "Which day?", options: ["Monday", ""], closesAt: "", membersSeeResults: true };

test("a poll that would close before the post goes out stops the schedule", () => {
  const poll = { question: "Which day?", options: ["Mon", "Fri"], closesAt: "2030-12-31T10:00", membersSeeResults: true };
  const scheduled = { ...written, poll, publishAt: "2031-01-01T10:00" };
  expect(blockedBy(scheduled, "schedule", ctx)).toBe("pollBeforePublish");
  expect(blockedBy({ ...scheduled, publishAt: poll.closesAt }, "schedule", ctx)).toBe("pollBeforePublish");
  expect(blockedBy({ ...scheduled, publishAt: "2030-12-31T09:59" }, "schedule", ctx)).toBeNull();
  expect(blockedBy({ ...scheduled, poll: { ...poll, closesAt: "" } }, "schedule", ctx)).toBeNull();
});

test("no way of sending drops an unfinished poll", () => {
  expect(blockedBy({ ...written, poll: halfPoll }, "publish", ctx)).toBe("poll");
  expect(blockedBy({ ...written, poll: halfPoll }, "draft", ctx)).toBe("poll");
  expect(blockedBy({ ...written, poll: halfPoll, publishAt: "2030-01-01T09:00" }, "schedule", ctx)).toBe("poll");
  expect(blockedBy({ ...written, poll: { ...halfPoll, options: ["Monday", "Friday"] } }, "draft", ctx)).toBeNull();
});

test("a title or cover the space has not stops the send instead of being left out", () => {
  expect(blockedBy({ ...written, title: "T" }, "publish", { ...ctx, place: { ...place, allowTitles: false } })).toBe("title");
  expect(blockedBy({ ...written, coverUrl: "/files/c" }, "draft", { ...ctx, place: { ...place, allowCover: false } })).toBe("cover");
  const required = { ...ctx, place: { ...place, topicRequired: true, hasTopics: true } };
  expect(blockedBy(written, "publish", required)).toBe("topic");
  expect(blockedBy(written, "draft", required)).toBeNull();
});

test("while a time is set, only scheduling sends, and only at a time still ahead", () => {
  const scheduled = { ...written, publishAt: "2030-01-01T09:00" };
  expect(blockedBy(scheduled, "schedule", ctx)).toBeNull();
  expect(blockedBy(scheduled, "publish", ctx)).toBe("scheduling");
  expect(blockedBy(scheduled, "draft", ctx)).toBe("scheduling");
  expect(blockedBy({ ...written, publishAt: "" }, "schedule", ctx)).toBe("noTime");
  expect(blockedBy({ ...written, publishAt: "2020-01-01T09:00" }, "schedule", ctx)).toBe("pastTime");
  // A space where the member cannot schedule does not turn the stored time into "now".
  const member = { ...ctx, place: { ...place, canModerate: false } };
  expect(blockedBy(scheduled, "schedule", member)).toBe("cannotSchedule");
  expect(blockedBy(scheduled, "publish", member)).toBe("scheduling");
});

test("nothing is sent while a file is on its way", () => {
  writeDraft("oda", () => written);
  const end = startUpload("oda");
  expect(heldDraft("oda").uploads).toBe(1);
  expect(blockedBy(readDraft("oda"), "publish", { ...ctx, uploading: heldDraft("oda").uploads > 0 })).toBe("uploading");
  expect(end()).toBe(true);
  expect(heldDraft("oda").uploads).toBe(0);
});

test("a file that arrives after its draft was thrown away or sent is not wanted", async () => {
  writeDraft("pia", () => written);
  const late = startUpload("pia");
  discardDraft("pia");
  expect(heldDraft("pia").uploads).toBe(0);
  const next = startUpload("pia");
  expect(late()).toBe(false);
  // The late one did not take the new draft's upload off the count.
  expect(heldDraft("pia").uploads).toBe(1);
  expect(next()).toBe(true);

  const server = slowServer();
  writeDraft("pia", () => written);
  const sending = sendDraft("pia", server.send);
  const during = startUpload("pia");
  await started();
  server.answers[0]!.ok();
  // It was not part of what was sent: the draft stays for it.
  expect((await sending)?.cleared).toBe(false);
  expect(during()).toBe(true);
  const again = sendDraft("pia", server.send);
  await started();
  server.answers[1]!.ok();
  expect((await again)?.cleared).toBe(true);
  expect(during()).toBe(false);
});

test("a file that arrives with its editor gone is put into the text", () => {
  writeDraft("quo", () => written);
  placeUpload("quo", { type: "image", attrs: { src: "/files/p" } });
  expect(readDraft("quo").body.content).toEqual([...(written.body.content ?? []), { type: "image", attrs: { src: "/files/p" } }]);
  expect(heldDraft("quo").arrivals).toBe(1);
});

test("the draft is on this device until it is sent, and the next tab finds it", async () => {
  const browser = fakeBrowser();
  const first = browser.open();
  await browser.run(first.checkingSignIn()("user-r"));
  const picture = new File(["p"], "p.png", { type: "image/png" });
  first.writeDraft("ria", () => ({ ...rememberFile(written, "/files/p", picture, "s1"), coverUrl: "/files/p", publishAt: "2020-01-01T09:00" }));
  await browser.settle();
  expect(first.heldDraft("ria").save).toBe("saved");
  first.close();
  const next = browser.open();
  await browser.run(next.checkingSignIn()("user-r"));
  await browser.run(next.claimDraft("ria"));
  const restored = next.readDraft("ria");
  expect(restored.body).toEqual(written.body);
  expect(blockedBy(restored, "schedule", ctx)).toBe("pastTime");
  // The file itself is gone, so it can stay in its space but cannot follow the post to another.
  expect(blockedBy({ ...restored, publishAt: null }, "publish", ctx)).toBeNull();
  expect(blockedBy({ ...restored, publishAt: null }, "publish", { ...ctx, place: { ...place, spaceId: "s2" } })).toBe("files");

  await browser.run(next.sendDraft("ria", async () => ({ id: "p" }) as Post));
  expect(browser.onDevice()).toEqual([]);
});

test("a send with no answer stays unconfirmed, and says when sending again is safe", async () => {
  const server = slowServer();
  writeDraft("tea", () => written);
  const sending = sendDraft("tea", server.send);
  expect(isRetry(readDraft("tea"), {})).toBe(true);
  expect(isRetry({ ...readDraft("tea"), title: "Changed" }, {})).toBe(false);
  await started();
  server.answers[0]!.fail();
  await sending.catch(() => {});
  expect(isRetry(readDraft("tea"), {})).toBe(true);
});

test("a send the server turned down is not unconfirmed", async () => {
  const server = slowServer();
  writeDraft("vic", () => written);
  const refused = sendDraft("vic", server.send);
  await started();
  server.answers[0]!.fail(Object.assign(new Error("Post is empty"), { status: 400 }));
  await refused.catch(() => {});
  expect(readDraft("vic").unconfirmed).toBeNull();
  // "Too often" says nothing about a try before it.
  await lost("vic", server);
  const limited = sendDraft("vic", server.send);
  await started();
  server.answers.at(-1)!.fail(Object.assign(new Error("Slow down"), { status: 429 }));
  await limited.catch(() => {});
  expect(readDraft("vic").unconfirmed).toBe(server.keys[1]!);
});
