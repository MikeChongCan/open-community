import { afterAll, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { drainOutbox, MAX_DELIVERY_ATTEMPTS, pruneOutbox } from "@terminus/core";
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

test("a retry after one handler failed runs only the handlers that have not succeeded yet", async () => {
  const s = await seed(db, `events-retry-${Date.now()}`);
  const type = `test.${crypto.randomUUID()}`;
  const [row] = await db.insert(schema.outboxEvents).values({ type, payload: { communityId: s.communityId, actorId: s.actors.admin.id, subjectType: "order", subjectId: crypto.randomUUID() } }).returning();
  let emails = 0;
  let newsletterCalls = 0;
  const handlers = {
    [type]: [
      () => void emails++,
      () => {
        if (++newsletterCalls === 1) throw new Error("newsletter down");
      },
    ],
  };
  const drainOurs = async () => {
    for (let i = 0; i < 20; i++) {
      await drainOutbox(db, handlers as never, 1000);
      const [now] = await db.select().from(schema.outboxEvents).where(eq(schema.outboxEvents.id, row!.id));
      if (now!.attempts > 0 || now!.processedAt) return now!;
    }
    throw new Error("event never drained");
  };
  expect((await drainOurs()).processedAt).toBeNull();
  await db.update(schema.outboxEvents).set({ availableAt: new Date(0) }).where(eq(schema.outboxEvents.id, row!.id));
  for (let i = 0; i < 20 && newsletterCalls < 2; i++) await drainOutbox(db, handlers as never, 1000);
  const [done] = await db.select().from(schema.outboxEvents).where(eq(schema.outboxEvents.id, row!.id));
  expect(done!.processedAt).not.toBeNull();
  expect({ emails, newsletterCalls }).toEqual({ emails: 1, newsletterCalls: 2 });
}, 30_000);

test("an email address leaves the outbox once its event is delivered, and old delivered events are pruned", async () => {
  const s = await seed(db, `events-email-${Date.now()}`);
  const type = `test.${crypto.randomUUID()}`;
  const [row] = await db
    .insert(schema.outboxEvents)
    .values({ type, payload: { communityId: s.communityId, actorId: s.actors.member.id, subjectType: "course", subjectId: crypto.randomUUID(), email: "buyer@example.com", orderId: "o1" } })
    .returning();
  const seenEmails: unknown[] = [];
  const handlers = { [type]: [(e: { payload: Record<string, unknown> }) => void seenEmails.push(e.payload.email)] };
  for (let i = 0; i < 20 && seenEmails.length === 0; i++) await drainOutbox(db, handlers as never, 1000);
  expect(seenEmails).toEqual(["buyer@example.com"]);
  const [delivered] = await db.select().from(schema.outboxEvents).where(eq(schema.outboxEvents.id, row!.id));
  expect(delivered!.payload).not.toHaveProperty("email");
  expect(delivered!.payload).toMatchObject({ orderId: "o1" });

  const old = new Date(Date.now() - 8 * 86_400_000);
  const [stale, failed, recent] = await db
    .insert(schema.outboxEvents)
    .values([
      { type, payload: {}, processedAt: old, createdAt: old },
      { type, payload: { email: "x@example.com" }, failedAt: new Date(Date.now() - 31 * 86_400_000), createdAt: old },
      { type, payload: {}, processedAt: new Date(), createdAt: old },
    ])
    .returning();
  await pruneOutbox(db);
  const left = await db.select({ id: schema.outboxEvents.id }).from(schema.outboxEvents).where(inArray(schema.outboxEvents.id, [stale!.id, failed!.id, recent!.id]));
  expect(left.map((r) => r.id)).toEqual([recent!.id]);
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());
