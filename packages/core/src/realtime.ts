import type { RedisClient } from "bun";

/**
 * Live updates for chat and live rooms. Events say what changed and where; clients refetch what they show, so an event
 * never carries content and a missed one costs at most a stale list until the next refetch.
 *
 * `InProcessRealtime` serves a single API process. `RedisRealtime` serves several: events go through Redis
 * pub/sub on a channel per community, and each process fans them out to its own subscribers.
 */
export type ChatEvent = {
  /** `post.created`: a post was published in a space (unread counts move); `roomId` and `spaceId` are the space's id. */
  type: "message.created" | "message.updated" | "message.deleted" | "reaction" | "read" | "room.updated" | "typing" | "post.created";
  roomId: string;
  actorId: string;
  messageId?: string;
  /** The thread a reply belongs to. */
  parentId?: string | null;
  spaceId?: string;
  postId?: string;
  /** `post.created`: the post's author is hidden, so the stream leaves `actorId` out for everyone else. */
  actorHidden?: boolean;
};

/** A chat event as a viewer gets it: `actorId` is null for a new post whose author is hidden. */
export type ViewerChatEvent = Omit<ChatEvent, "actorId" | "actorHidden"> & { actorId: string | null };

/** A live room's roster changed, or a WebRTC signal waits for `toActorId` (fetched with `live.signals`). */
export type LiveEvent = { type: "live.roster"; roomId: string } | { type: "live.signal"; roomId: string; toActorId: string };

export type RealtimeEvent = ChatEvent | LiveEvent;

export const isLiveEvent = (event: RealtimeEvent): event is LiveEvent => event.type === "live.roster" || event.type === "live.signal";

export interface Realtime {
  publish(communityId: string, event: RealtimeEvent): void;
  /** Every event of the community until the signal aborts; callers filter what the viewer may see. */
  subscribe(communityId: string, signal?: AbortSignal): AsyncIterable<RealtimeEvent>;
}

type Listener = (event: RealtimeEvent) => void;

/** This process's subscribers, per community. */
class Listeners {
  #byCommunity = new Map<string, Set<Listener>>();

  /** Adds a listener; true when it is the community's first. */
  add(communityId: string, listener: Listener) {
    const set = this.#byCommunity.get(communityId) ?? new Set();
    this.#byCommunity.set(communityId, set);
    set.add(listener);
    return set.size === 1;
  }

  /** Removes a listener; true when it was the community's last. */
  remove(communityId: string, listener: Listener) {
    const set = this.#byCommunity.get(communityId);
    if (!set?.delete(listener) || set.size > 0) return false;
    this.#byCommunity.delete(communityId);
    return true;
  }

  emit(communityId: string, event: RealtimeEvent) {
    for (const listener of this.#byCommunity.get(communityId) ?? []) listener(event);
  }

  communities() {
    return [...this.#byCommunity.keys()];
  }
}

/** Queues a listener's events and yields them until the signal aborts. */
async function* stream(listeners: Listeners, communityId: string, signal: AbortSignal | undefined, onFirst?: () => Promise<void>, onLast?: () => void) {
  const queue: RealtimeEvent[] = [];
  let wake: (() => void) | null = null;
  const listener = (event: RealtimeEvent) => {
    // A slow consumer drops the oldest events rather than growing without bound.
    if (queue.length >= 500) queue.shift();
    queue.push(event);
    wake?.();
  };
  const onAbort = () => wake?.();
  const first = listeners.add(communityId, listener);
  signal?.addEventListener("abort", onAbort);
  try {
    if (first) await onFirst?.();
    while (!signal?.aborted) {
      if (queue.length === 0) await new Promise<void>((resolve) => (wake = resolve));
      wake = null;
      while (queue.length > 0 && !signal?.aborted) yield queue.shift()!;
    }
  } finally {
    if (listeners.remove(communityId, listener)) onLast?.();
    signal?.removeEventListener("abort", onAbort);
  }
}

export class InProcessRealtime implements Realtime {
  #listeners = new Listeners();

  publish(communityId: string, event: RealtimeEvent) {
    this.#listeners.emit(communityId, event);
  }

  subscribe(communityId: string, signal?: AbortSignal): AsyncGenerator<RealtimeEvent> {
    return stream(this.#listeners, communityId, signal);
  }
}

/**
 * Events through Redis pub/sub (`terminus:chat:<communityId>`), so a message sent to one API process reaches
 * subscribers on every other. One extra connection per process carries all of its subscriptions; a channel is
 * subscribed while this process has a subscriber for the community. Publishing is fire-and-forget like the
 * in-process version: a failure is reported, never thrown at the request that caused the event.
 */
export class RedisRealtime implements Realtime {
  #listeners = new Listeners();
  #redis: RedisClient;
  #subscriber: Promise<RedisClient> | null = null;
  #onError: (error: unknown) => void;
  #prefix: string;
  #closed = false;
  /** Channels subscribed on the current subscriber connection. */
  #channels = new Set<string>();

  constructor(redis: RedisClient, opts: { prefix?: string; onError?: (error: unknown) => void } = {}) {
    this.#redis = redis;
    this.#prefix = opts.prefix ?? "terminus:chat:";
    this.#onError = opts.onError ?? ((error) => console.error("[realtime]", error));
  }

  /** Errors after `close()` (pending unsubscribes) are expected and dropped. */
  #report = (error: unknown) => {
    if (!this.#closed) this.#onError(error);
  };

  #dispatch = (message: string, channel: string) => {
    let event: RealtimeEvent;
    try {
      event = JSON.parse(message);
    } catch {
      return;
    }
    this.#listeners.emit(channel.slice(this.#prefix.length), event);
  };

  #connect() {
    this.#subscriber ??= this.#redis.duplicate().then((sub) => {
      // A reconnected client has lost its subscriptions on the server (though not its listeners): subscribe afresh.
      let connections = sub.connected ? 1 : 0;
      sub.onconnect = () => {
        if (connections++ === 0) return;
        for (const channel of this.#channels) sub.unsubscribe(channel).then(() => sub.subscribe(channel, this.#dispatch)).catch(this.#report);
      };
      // Out of retries: report it, and start over on a new connection in a few seconds.
      sub.onclose = (error) => {
        if (this.#closed) return;
        this.#report(error);
        this.#subscriber = null;
        this.#channels.clear();
        setTimeout(() => {
          for (const communityId of this.#listeners.communities()) this.#ensure(this.#prefix + communityId).catch(this.#report);
        }, 5000).unref();
      };
      return sub;
    });
    return this.#subscriber;
  }

  /** Subscribes to a channel unless the current connection already is. */
  async #ensure(channel: string) {
    const sub = await this.#connect();
    if (this.#channels.has(channel)) return;
    this.#channels.add(channel);
    await sub.subscribe(channel, this.#dispatch).catch((error) => {
      this.#channels.delete(channel);
      throw error;
    });
  }

  async #drop(channel: string) {
    const sub = await this.#connect();
    if (this.#channels.delete(channel)) await sub.unsubscribe(channel);
  }

  publish(communityId: string, event: RealtimeEvent) {
    this.#redis.publish(this.#prefix + communityId, JSON.stringify(event)).catch(this.#report);
  }

  subscribe(communityId: string, signal?: AbortSignal): AsyncGenerator<RealtimeEvent> {
    const channel = this.#prefix + communityId;
    return stream(
      this.#listeners,
      communityId,
      signal,
      () => this.#ensure(channel),
      () => void this.#drop(channel).catch(this.#report),
    );
  }

  /** Closes the subscriber connection (the client passed in stays open). */
  async close() {
    this.#closed = true;
    const sub = await this.#subscriber;
    this.#subscriber = null;
    sub?.close();
  }
}

/** On Redis when there is a client (see `redisFromEnv`), else in-process (one API process). */
export function realtimeFor(redis: RedisClient | undefined, onError?: (error: unknown) => void): Realtime {
  return redis ? new RedisRealtime(redis, { onError }) : new InProcessRealtime();
}
