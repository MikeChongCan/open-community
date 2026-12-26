import { expect, test } from "bun:test";
import { chatPlace, commentPlace, discardMessage, readMessageDraft, resendMessage, sendMessage, unsent, writeMessage } from "./message-draft";
import { EMPTY_DOC, textToDoc } from "./richtext";

const refuse = () => Promise.reject(new Error("No network"));

test("what is written under one post stays under that post, per member and per reply", () => {
  const onA = commentPlace("ana", "a");
  writeMessage(onA, textToDoc("For A"));
  for (const other of [commentPlace("ana", "b"), commentPlace("ben", "a"), commentPlace("ana", "a", "c1")]) expect(readMessageDraft(other).body).toEqual(EMPTY_DOC);
  expect(readMessageDraft(onA).body).toEqual(textToDoc("For A"));
});

test("a comment that did not get across waits, and leaves once it does", async () => {
  const key = commentPlace("ana", "fails");
  writeMessage(key, textToDoc("One"));
  const sent = sendMessage(key, refuse);
  expect(readMessageDraft(key).body).toEqual(EMPTY_DOC);
  expect(await sent).toBe(false);
  const [waiting] = unsent(readMessageDraft(key));
  expect(waiting?.body).toEqual(textToDoc("One"));
  // Still marked while it is tried again, and only tried once at a time.
  let arrive!: () => void;
  const again = resendMessage(key, waiting!.id, () => new Promise<void>((resolve) => (arrive = resolve)));
  expect(unsent(readMessageDraft(key))).toHaveLength(1);
  expect(await resendMessage(key, waiting!.id, refuse)).toBe(false);
  arrive();
  expect(await again).toBe(true);
  expect(readMessageDraft(key).outgoing).toEqual([]);
});

test("a second failure does not replace the first", async () => {
  const key = commentPlace("ana", "twice");
  for (const text of ["One", "Two"]) {
    writeMessage(key, textToDoc(text));
    await sendMessage(key, refuse);
  }
  expect(unsent(readMessageDraft(key)).map((c) => c.body)).toEqual([textToDoc("One"), textToDoc("Two")]);
  discardMessage(key, unsent(readMessageDraft(key))[0]!.id);
  expect(unsent(readMessageDraft(key)).map((c) => c.body)).toEqual([textToDoc("Two")]);
});

test("what is written while a comment is on its way stays in the box", async () => {
  const key = commentPlace("ana", "typing");
  writeMessage(key, textToDoc("One"));
  const sent = sendMessage(key, () => Promise.resolve());
  writeMessage(key, textToDoc("Two"));
  await sent;
  expect(readMessageDraft(key).body).toEqual(textToDoc("Two"));
});

test("every try to send one carries the same key, and each comment or message has its own", async () => {
  const place = chatPlace("ana", "room");
  const keys: string[] = [];
  const lost = (_body: unknown, key: string) => (keys.push(key), refuse());
  for (let i = 0; i < 2; i++) {
    writeMessage(place, textToDoc("Same words"));
    await sendMessage(place, lost);
  }
  const [first, second] = unsent(readMessageDraft(place));
  await resendMessage(place, first!.id, lost);
  await resendMessage(place, second!.id, lost);
  expect(keys[0]).not.toBe(keys[1]);
  expect(keys.slice(2)).toEqual(keys.slice(0, 2));
});

test("a message that did not go out waits while later ones do, in its own conversation and thread", async () => {
  const place = chatPlace("ana", "busy");
  writeMessage(place, textToDoc("Lost"));
  await sendMessage(place, refuse);
  writeMessage(place, textToDoc("Fine"));
  expect(await sendMessage(place, () => Promise.resolve())).toBe(true);
  expect(unsent(readMessageDraft(place)).map((m) => m.body)).toEqual([textToDoc("Lost")]);
  for (const other of [chatPlace("ana", "busy", "root"), chatPlace("ben", "busy"), chatPlace("ana", "quiet")]) expect(readMessageDraft(other).outgoing).toEqual([]);
});
