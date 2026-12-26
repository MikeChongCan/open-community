import { QueryClient } from "@tanstack/react-query";
import { expect, test } from "bun:test";
import { press } from "./optimistic";

/** A server that holds one value and answers each write when the test says so. */
function server(start: boolean) {
  const state = { held: start, writes: [] as boolean[], answer: [] as ((ok: boolean) => void)[] };
  const write = (value: boolean) =>
    new Promise<void>((resolve, reject) => {
      state.writes.push(value);
      state.answer.push((ok) => {
        if (!ok) return reject(new Error("refused"));
        state.held = value;
        resolve();
      });
    });
  return { state, write };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(start: boolean) {
  const queryClient = new QueryClient();
  const { state, write } = server(start);
  const screen = { shown: start, errors: [] as string[], settled: [] as boolean[] };
  const set = (value: boolean) =>
    press(
      queryClient,
      {
        key: "like:1",
        shown: screen.shown,
        show: (v) => void (screen.shown = v),
        write,
        settled: (v) => void screen.settled.push(v),
        failed: (e) => void screen.errors.push(e.message),
      },
      value,
    );
  return { state, screen, set };
}

test("shows at once, before the server answers", async () => {
  const { state, screen, set } = setup(false);
  const done = set(true);
  expect(screen.shown).toBe(true);
  await tick();
  expect(state.held).toBe(false);
  state.answer[0]!(true);
  await done;
  expect(state.held).toBe(true);
  expect(screen.settled).toEqual([true]);
});

test("a refused write puts back what the server holds, and says so", async () => {
  const { state, screen, set } = setup(false);
  const done = set(true);
  await tick();
  state.answer[0]!(false);
  await done;
  expect(screen.shown).toBe(false);
  expect(screen.errors).toEqual(["refused"]);
  expect(screen.settled).toEqual([]);
});

test("a double click never races itself: one writer, and it ends on what was pressed last", async () => {
  const { state, screen, set } = setup(false);
  const first = set(true);
  const second = set(false);
  expect(screen.shown).toBe(false);
  await tick();
  // Only the first write is out.
  expect(state.writes).toEqual([true]);
  state.answer[0]!(true);
  await tick();
  expect(state.writes).toEqual([true, false]);
  state.answer[1]!(true);
  await Promise.all([first, second]);
  expect(state.held).toBe(false);
  expect(screen.shown).toBe(false);
});

test("three quick presses send one write, because the last matches what is on its way", async () => {
  const { state, screen, set } = setup(false);
  const done = Promise.all([set(true), set(false), set(true)]);
  await tick();
  state.answer[0]!(true);
  await done;
  expect(state.writes).toEqual([true]);
  expect(screen.shown).toBe(true);
});

test("when the second write fails, the screen goes back to what the first one left", async () => {
  const { state, screen, set } = setup(false);
  const done = Promise.all([set(true), set(false)]);
  await tick();
  state.answer[0]!(true);
  await tick();
  state.answer[1]!(false);
  await done;
  expect(state.held).toBe(true);
  expect(screen.shown).toBe(true);
  // The next press starts a new writer.
  const again = set(false);
  await tick();
  state.answer[2]!(true);
  await again;
  expect(screen.shown).toBe(false);
});
