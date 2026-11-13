import { expect, test } from "bun:test";
import { liveStream } from "./live-stream";

/** A server that counts open connections; each one stays open until aborted or its iterator is returned. */
function server({ honorSignal }: { honorSignal: boolean }) {
  let open = 0;
  let opened = 0;
  const connect = async (signal: AbortSignal): Promise<AsyncIterable<string>> => {
    open++;
    opened++;
    let closed = false;
    let release = () => {};
    const close = () => {
      if (closed) return;
      closed = true;
      open--;
      release();
    };
    if (honorSignal) signal.addEventListener("abort", close);
    return {
      [Symbol.asyncIterator]: () => ({
        next: () =>
          new Promise<IteratorResult<string>>((resolve) => {
            if (closed) return resolve({ done: true, value: undefined });
            release = () => resolve({ done: true, value: undefined });
          }),
        return: async () => (close(), { done: true, value: undefined }),
      }),
    };
  };
  return { connect, open: () => open, opened: () => opened };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

for (const honorSignal of [true, false]) {
  test(`ten background/foreground switches leave one connection (fetch ${honorSignal ? "honors" : "ignores"} the signal)`, async () => {
    const s = server({ honorSignal });
    const stream = liveStream({ open: s.connect, onEvent: () => {}, onConnected: () => {} });
    stream.start();
    await tick();
    expect(s.open()).toBe(1);
    for (let i = 0; i < 10; i++) {
      stream.stop();
      await stream.closed();
      expect(s.open()).toBe(0);
      stream.start();
      await tick();
      expect(s.open()).toBe(1);
    }
    expect(s.opened()).toBe(11);
    stream.stop();
    await stream.closed();
    expect(s.open()).toBe(0);
  });
}

test("a reopen right after stop waits for the old connection to close", async () => {
  const s = server({ honorSignal: true });
  const stream = liveStream({ open: s.connect, onEvent: () => {}, onConnected: () => {} });
  for (let i = 0; i < 10; i++) {
    stream.start();
    stream.stop();
  }
  stream.start();
  stream.start();
  await tick();
  await tick();
  expect(s.open()).toBe(1);
  expect(s.opened()).toBe(1);
  stream.stop();
  await stream.closed();
  expect(s.open()).toBe(0);
});

test("delivers events, reports the connection, and reconnects with backoff when it drops", async () => {
  const events: string[] = [];
  const status: boolean[] = [];
  const waits: number[] = [];
  let calls = 0;
  const stream = liveStream<string>({
    open: async () => {
      calls++;
      if (calls === 2) throw new Error("refused");
      return (async function* () {
        yield `e${calls}`;
      })();
    },
    onEvent: (e) => events.push(e),
    onConnected: (on) => status.push(on),
    wait: async (ms) => {
      waits.push(ms);
      if (calls === 3) stream.stop();
    },
  });
  stream.start();
  await stream.closed();
  expect(events).toEqual(["e1", "e3"]);
  expect(status).toEqual([true, false, false, true, false]);
  expect(waits).toEqual([1000, 2000, 1000]);
  expect(calls).toBe(3);
});
