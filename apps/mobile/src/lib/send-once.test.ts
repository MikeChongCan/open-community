import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { sendOnce } from "./send-once";

const client = () => new QueryClient({ defaultOptions: { mutations: { networkMode: "always" } } });
const failing = (...errors: object[]) => {
  let calls = 0;
  return {
    calls: () => calls,
    call: async () => {
      const error = errors[calls++];
      if (error) throw Object.assign(new Error("no"), error);
      return "sent";
    },
  };
};

test("a lost answer is asked for again instead of being called a failure", async () => {
  const lost = failing({}, { status: 502 });
  expect(await sendOnce(client(), lost.call, () => 0)).toBe("sent");
  expect(lost.calls()).toBe(3);
});

test("it gives up after three, and at once on a refusal or without a connection", async () => {
  const dead = failing({}, {}, {}, {});
  await expect(sendOnce(client(), dead.call, () => 0)).rejects.toThrow("no");
  expect(dead.calls()).toBe(3);
  for (const answer of [{ status: 403 }, { code: "OFFLINE" }]) {
    const refused = failing(answer);
    await sendOnce(client(), refused.call, () => 0).catch(() => {});
    expect(refused.calls()).toBe(1);
  }
});
