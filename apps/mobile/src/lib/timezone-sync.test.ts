import { QueryClient } from "@tanstack/react-query";
import { followSavedTimeZone, setSavedTimeZone } from "@terminus/client";
import { afterEach, describe, expect, test } from "bun:test";
import { eventRowTime, syncMemberTimezone } from "./event-time";
import type { Me } from "./types";

const ME_KEY = [["me", "get"]] as const;
const PROFILE_KEY = [["me", "profile"]] as const;

const makeMe = (timezone: string | null, communityTimezone = "Asia/Shanghai", overrides: Partial<Me> = {}): Me =>
  ({
    id: "m1",
    communityId: "c1",
    timezone,
    community: { id: "c1", slug: "demo", name: "Demo", timezone: communityTimezone },
    ...overrides,
  }) as Me;

/** The query cache tells its listeners on the next tick. */
const tick = () => new Promise((done) => setTimeout(done, 5));

describe("syncMemberTimezone", () => {
  afterEach(() => setSavedTimeZone(null));
  const eventStart = new Date("2026-12-10T15:00:00Z"); // 10:00 AM America/New_York, 8:00 AM America/Denver, 11:00 PM Asia/Shanghai

  test("updates cached me.get immediately when server adopts device timezone so launch 1 matches launch 2", async () => {
    const qc = new QueryClient();
    const initial = makeMe("America/Denver");
    // As the app's root does: the zone on screen follows me.get.
    const stop = followSavedTimeZone(qc, ME_KEY);
    qc.setQueryData(ME_KEY, initial);
    await tick();

    // Before sync, stale server timezone yields 8:00 AM.
    expect(eventRowTime(eventStart, qc.getQueryData<Me>(ME_KEY))).toEqual({ time: "8:00 AM", community: "11:00 PM" });

    const calls: string[] = [];
    const effective = await syncMemberTimezone({
      member: initial,
      deviceZone: "America/New_York",
      setTimezone: async ({ timezone }) => {
        calls.push(timezone);
        return { timezone };
      },
      queryClient: qc,
      meQueryKey: ME_KEY,
      profileQueryKey: PROFILE_KEY,
    });

    expect(calls).toEqual(["America/New_York"]);
    expect(effective).toBe("America/New_York");
    expect(qc.getQueryData<Me>(ME_KEY)?.timezone).toBe("America/New_York");
    await tick();
    expect(eventRowTime(eventStart, qc.getQueryData<Me>(ME_KEY))).toEqual({ time: "10:00 AM", community: "11:00 PM" });
    stop();
  });

  test("preserves server-returned manual timezone when member disabled auto-timezone", async () => {
    const qc = new QueryClient();
    const initial = makeMe("Europe/London");
    qc.setQueryData(ME_KEY, initial);

    const effective = await syncMemberTimezone({
      member: initial,
      deviceZone: "America/New_York",
      setTimezone: async () => ({ timezone: "Europe/London" }),
      queryClient: qc,
      meQueryKey: ME_KEY,
      profileQueryKey: PROFILE_KEY,
    });

    expect(effective).toBe("Europe/London");
    expect(qc.getQueryData<Me>(ME_KEY)?.timezone).toBe("Europe/London");
  });

  test("no-ops when cached member timezone already matches device timezone", async () => {
    const qc = new QueryClient();
    const initial = makeMe("America/New_York");
    qc.setQueryData(ME_KEY, initial);

    let called = false;
    const effective = await syncMemberTimezone({
      member: initial,
      deviceZone: "America/New_York",
      setTimezone: async ({ timezone }) => {
        called = true;
        return { timezone };
      },
      queryClient: qc,
      meQueryKey: ME_KEY,
      profileQueryKey: PROFILE_KEY,
    });

    expect(called).toBe(false);
    expect(effective).toBeNull();
  });

  test("does not patch cache if member switched community while setTimezone was in flight", async () => {
    const qc = new QueryClient();
    const oldMember = makeMe("America/Denver", "Asia/Shanghai", { communityId: "c1" });
    const nextMember = makeMe("Europe/Berlin", "Europe/Berlin", { communityId: "c2" });
    qc.setQueryData(ME_KEY, nextMember);

    await syncMemberTimezone({
      member: oldMember,
      deviceZone: "America/New_York",
      setTimezone: async ({ timezone }) => ({ timezone }),
      queryClient: qc,
      meQueryKey: ME_KEY,
      profileQueryKey: PROFILE_KEY,
    });

    expect(qc.getQueryData<Me>(ME_KEY)?.timezone).toBe("Europe/Berlin");
  });
});
