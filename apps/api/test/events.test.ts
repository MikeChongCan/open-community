import { afterAll, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { drainOutbox, MAX_DELIVERY_ATTEMPTS } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { seed } from "../src/seed";

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");

test("a failing handler does not block later events and is retried with backoff", async () => {
  const s = await seed(db, `events-${Date.now()}`);
  const type = `test.${crypto.randomUUID()}`;
  const base = { communityId: s.communityId, actorId: s.actors.admin.id, subjectType: "post", subjectId: crypto.randomUUID() };
  const [bad, good] = await db
    .insert(schema.outboxEvents)
    .values([
      { type, payload: { ...base, fail: true } },
      { type, payload: { ...base, fail: false } },
    ])
    .returning();

  const seen: string[] = [];
  const handlers = {
    [type]: [
      async (e: { id: string; payload: Record<string, unknown> }) => {
        if (e.payload.fail) throw new Error("boom");
        seen.push(e.id);
      },
    ],
  };
  // Earlier test files can leave more than one batch in the shared outbox: drain until ours is delivered.
  for (let i = 0; i < 20 && !seen.includes(good!.id); i++) await drainOutbox(db, handlers as never, 1000);
  expect(seen).toEqual([good!.id]);

  const rows = await db.select().from(schema.outboxEvents).where(inArray(schema.outboxEvents.id, [bad!.id, good!.id]));
  const badRow = rows.find((r) => r.id === bad!.id)!;
  expect(badRow.processedAt).toBeNull();
  expect(badRow.attempts).toBe(1);
  expect(badRow.lastError).toContain("boom");
  expect(badRow.availableAt.getTime()).toBeGreaterThan(Date.now());
  expect(rows.find((r) => r.id === good!.id)!.processedAt).not.toBeNull();

  // After the last allowed attempt the event is parked as failed.
  await db
    .update(schema.outboxEvents)
    .set({ attempts: MAX_DELIVERY_ATTEMPTS - 1, availableAt: new Date(0) })
    .where(eq(schema.outboxEvents.id, bad!.id));
  for (let i = 0; i < 20; i++) {
    await drainOutbox(db, handlers as never, 1000);
    const [row] = await db.select().from(schema.outboxEvents).where(eq(schema.outboxEvents.id, bad!.id));
    if (row!.failedAt) break;
  }
  const [parked] = await db.select().from(schema.outboxEvents).where(eq(schema.outboxEvents.id, bad!.id));
  expect(parked!.failedAt).not.toBeNull();
  // Draining also delivers what earlier test files left in the shared outbox, which can take a while.
}, 30_000);

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());
