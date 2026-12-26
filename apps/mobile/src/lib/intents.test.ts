import { expect, test } from "bun:test";
import { createIntents } from "./intents";

/** A server call that waits until the test answers it. */
function server() {
  const calls: { value: unknown; ok: () => void; fail: () => void }[] = [];
  const send = (value: unknown) =>
    new Promise<void>((resolve, reject) => calls.push({ value, ok: () => resolve(), fail: () => reject(new Error("offline")) }));
  return { calls, send };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("the screen changes on press and goes back with a message when the server refuses", async () => {
  const intents = createIntents();
  const { calls, send } = server();
  const shown: boolean[] = [];
  const errors: string[] = [];
  const done = intents.set({ key: "like:p1", from: false, to: true, apply: (v) => void shown.push(v), send, failed: (e) => errors.push(e.message) });
  await tick();
  expect(shown).toEqual([true]);
  calls[0]!.fail();
  await done;
  expect(shown).toEqual([true, false]);
  expect(errors).toEqual(["offline"]);
});

test("two quick taps end where the person left it, one call at a time", async () => {
  const intents = createIntents();
  const { calls, send } = server();
  const shown: boolean[] = [];
  const intent = (to: boolean) => intents.set({ key: "like:p1", from: !to, to, apply: (v) => void shown.push(v), send, failed: () => {} });
  const first = intent(true);
  await tick();
  expect(await intent(false)).toBe(false);
  expect(shown).toEqual([true, false]);
  expect(calls.length).toBe(1);
  calls[0]!.ok();
  await tick();
  expect(calls.map((c) => c.value)).toEqual([true, false]);
  calls[1]!.ok();
  expect(await first).toBe(true);
  expect(shown.at(-1)).toBe(false);
});

test("a tap and its undo before the first call leaves nothing to send twice", async () => {
  const intents = createIntents();
  const { calls, send } = server();
  const intent = (to: boolean) => intents.set({ key: "like:p1", from: !to, to, apply: () => {}, send, failed: () => {} });
  const first = intent(true);
  await tick();
  await intent(false);
  await intent(true);
  calls[0]!.ok();
  await first;
  expect(calls.length).toBe(1);
});

test("what the server made of an answer is what a later failure goes back to", async () => {
  const intents = createIntents();
  const shown: string[] = [];
  let answers = 0;
  const intent = (from: string, to: string, send: () => Promise<unknown>) =>
    intents.set({ key: "rsvp:e1", from, to, apply: (v) => void shown.push(v), send, outcome: (a) => (a as { status: string }).status, failed: () => {} });
  // The last seat went meanwhile: asked to go, put on the waitlist. "Can't go" was pressed before that answer.
  let answer = (_: unknown) => {};
  const first = intent("none", "going", () => (answers++ ? Promise.reject(new Error("offline")) : new Promise((ok) => (answer = ok))));
  await tick();
  await intent("going", "not_going", () => Promise.reject(new Error("offline")));
  answer({ status: "waitlist" });
  await first;
  expect(shown).toEqual(["going", "not_going", "waitlist"]);
  await intent("none", "going", async () => ({ status: "waitlist" }));
  expect(shown.slice(-2)).toEqual(["going", "waitlist"]);
});
