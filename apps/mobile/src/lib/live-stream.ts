type Options<T> = {
  /** Opens the stream; the signal aborts it. */
  open: (signal: AbortSignal) => Promise<AsyncIterable<T>>;
  onEvent: (event: T) => void;
  onConnected: (on: boolean) => void;
  /** Waits before reconnecting; resolves early when the signal aborts. */
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
};

const abortableWait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });

/**
 * At most one open stream, reconnecting with backoff while started. stop() aborts the request and returns the
 * iterator, so the response body is cancelled even when the fetch underneath ignores the signal, and start() opens
 * the next stream only once the previous one has closed: each request holds a connection to the host, and leaked ones
 * use up the few the platform allows per host.
 */
export function liveStream<T>({ open, onEvent, onConnected, wait = abortableWait }: Options<T>) {
  let controller: AbortController | null = null;
  let closed: Promise<void> = Promise.resolve();

  const run = async (signal: AbortSignal) => {
    let delay = 1000;
    while (!signal.aborted) {
      let iterator: AsyncIterator<T> | undefined;
      const close = () => void iterator?.return?.()?.catch(() => {});
      signal.addEventListener("abort", close);
      try {
        const stream = await open(signal);
        iterator = stream[Symbol.asyncIterator]();
        if (signal.aborted) {
          close();
          break;
        }
        onConnected(true);
        delay = 1000;
        for (let next = await iterator.next(); !next.done; next = await iterator.next()) onEvent(next.value);
      } catch {
        // Dropped, refused or not supported here: the caller polls until it comes back.
      } finally {
        signal.removeEventListener("abort", close);
      }
      onConnected(false);
      if (signal.aborted) break;
      await wait(delay, signal);
      delay = Math.min(delay * 2, 30_000);
    }
  };

  return {
    start() {
      if (controller) return;
      const c = new AbortController();
      controller = c;
      closed = closed.then(() => (c.signal.aborted ? undefined : run(c.signal)));
    },
    stop() {
      controller?.abort();
      controller = null;
    },
    /** Settles once no stream is open or opening. */
    closed: () => closed,
  };
}
