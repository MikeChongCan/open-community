import path from "node:path";
import { assertScope, defineModule, DomainError, domainErrors, implement, type Ctx, type DomainEvent } from "@terminus/sdk";
import type { Conn, Db } from "@terminus/db";
import { newsletterContract } from "./contract";
import { publicRoutes } from "./public";
import * as nl from "./service";

const os = implement(newsletterContract).$context<Ctx>().use(domainErrors);

function admin(ctx: Ctx) {
  assertScope(ctx, "newsletter.admin");
  if (ctx.viewer.role !== "admin") throw new DomainError("FORBIDDEN", "Admins only", "ADMINS_ONLY");
  return ctx.viewer.communityId;
}

const router = os.router({
  status: os.status.handler(async ({ context: ctx }) => {
    assertScope(ctx, "newsletter.read");
    return { subscribed: await nl.memberSubscribed(ctx.db, ctx.viewer.communityId, ctx.viewer.id) };
  }),
  subscribe: os.subscribe.handler(async ({ context: ctx }) => {
    assertScope(ctx, "newsletter.subscribe");
    await nl.setMemberSubscription(ctx.db, ctx.viewer.communityId, ctx.viewer.id, true);
    return { subscribed: true as const };
  }),
  unsubscribe: os.unsubscribe.handler(async ({ context: ctx }) => {
    assertScope(ctx, "newsletter.subscribe");
    await nl.setMemberSubscription(ctx.db, ctx.viewer.communityId, ctx.viewer.id, false);
    return { subscribed: false as const };
  }),

  subscriberCounts: os.subscriberCounts.handler(({ context: ctx }) => nl.subscriberCounts(ctx.db, admin(ctx))),
  listSubscribers: os.listSubscribers.handler(({ context: ctx, input }) => nl.listSubscribers(ctx.db, admin(ctx), input)),
  exportSubscribers: os.exportSubscribers.handler(async ({ context: ctx, input }) => ({ csv: await nl.exportSubscribers(ctx.db, admin(ctx), input.status) })),
  importSubscribers: os.importSubscribers.handler(({ context: ctx, input }) => nl.importSubscribers(ctx.db, admin(ctx), input.csv)),
  addSubscriber: os.addSubscriber.handler(async ({ context: ctx, input }) => {
    const communityId = admin(ctx);
    const result = await nl.addConfirmed(ctx.db, { communityId, email: input.email, source: "admin" });
    return { result, subscriber: await nl.subscriberByEmail(ctx.db, communityId, input.email) };
  }),
  removeSubscriber: os.removeSubscriber.handler(async ({ context: ctx, input }) => {
    await nl.removeSubscriber(ctx.db, admin(ctx), input.id);
    return { ok: true as const };
  }),
  eraseSubscriber: os.eraseSubscriber.handler(async ({ context: ctx, input }) => {
    await nl.eraseSubscriber(ctx.db, admin(ctx), input.id);
    return { ok: true as const };
  }),

  getSettings: os.getSettings.handler(({ context: ctx }) => nl.getSettings(ctx.db, admin(ctx))),
  updateSettings: os.updateSettings.handler(({ context: ctx, input }) => nl.updateSettings(ctx.db, admin(ctx), input)),
  audienceOptions: os.audienceOptions.handler(({ context: ctx }) => nl.audienceOptions(ctx.db, admin(ctx))),

  listBroadcasts: os.listBroadcasts.handler(async ({ context: ctx }) => ({ items: await nl.listBroadcasts(ctx.db, admin(ctx)) })),
  getBroadcast: os.getBroadcast.handler(({ context: ctx, input }) => nl.getBroadcast(ctx.db, admin(ctx), input.id)),
  createBroadcast: os.createBroadcast.handler(({ context: ctx, input }) => nl.createBroadcast(ctx.db, admin(ctx), ctx.viewer.id, input)),
  updateBroadcast: os.updateBroadcast.handler(({ context: ctx, input }) => nl.updateBroadcast(ctx.db, admin(ctx), input)),
  deleteBroadcast: os.deleteBroadcast.handler(async ({ context: ctx, input }) => {
    await nl.deleteBroadcast(ctx.db, admin(ctx), input.id);
    return { ok: true as const };
  }),
  previewBroadcast: os.previewBroadcast.handler(({ context: ctx, input }) => nl.previewBroadcast(ctx.db, admin(ctx), input.id, ctx.webUrl)),
  testBroadcast: os.testBroadcast.handler(({ context: ctx, input }) =>
    nl.testBroadcast({ db: ctx.db, sendEmail: ctx.sendEmail, webUrl: ctx.webUrl, communityId: admin(ctx), actorId: ctx.viewer.id }, input.id),
  ),
  sendBroadcast: os.sendBroadcast.handler(({ context: ctx, input }) => nl.sendBroadcast(ctx.db, admin(ctx), input)),
  cancelBroadcast: os.cancelBroadcast.handler(({ context: ctx, input }) => nl.cancelBroadcast(ctx.db, admin(ctx), input.id)),
});

const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const subjectTypeOf = (v: unknown) => (v === "course" || v === "group" ? v : null);

/** `purchase.completed` / `purchase.refunded` (commerce): `{ communityId, actorId, email, subjectType, subjectId, mode, orderId }`. */
async function purchaseOf(event: DomainEvent, db: Conn): Promise<nl.Purchase | null> {
  const orderId = str(event.payload.orderId);
  const subjectType = subjectTypeOf(event.subjectType);
  if (!orderId || !subjectType || !event.subjectId) return null;
  const actorId = str(event.actorId);
  const email = nl.normalizeEmail(str(event.payload.email)) ?? (actorId ? await nl.memberEmailOf(db, actorId) : null);
  return { orderId, communityId: event.communityId, actorId, email, subjectType, subjectId: event.subjectId };
}

async function onPurchase(event: DomainEvent, { db }: { db: Db }) {
  await nl.unlessDeleted(db, str(event.actorId), async (tx) => {
    const purchase = await purchaseOf(event, tx);
    if (!purchase) return;
    await nl.recordPurchase(tx, purchase);
    await nl.addConfirmed(tx, { communityId: purchase.communityId, email: purchase.email, actorId: purchase.actorId, source: "purchase" });
  });
}

async function onRefund(event: DomainEvent, { db }: { db: Db }) {
  await nl.unlessDeleted(db, str(event.actorId), async (tx) => {
    const purchase = await purchaseOf(event, tx);
    if (purchase) await nl.recordRefund(tx, purchase);
  });
}

export default defineModule({
  id: "newsletter",
  name: "Newsletter",
  description: "A mailing list with double opt-in sign-up, member and buyer auto-add, and admin broadcasts with one-click unsubscribe.",
  router,
  scopes: ["newsletter.read", "newsletter.subscribe", "newsletter.admin"],
  migrations: { folder: path.resolve(import.meta.dirname, "../migrations") },
  publicRoutes,
  events: {
    "member.joined": [
      async (event, { db }) => {
        const actorId = event.actorId;
        await nl.unlessDeleted(db, actorId, async (tx) => {
          await nl.addConfirmed(tx, { communityId: event.communityId, email: await nl.memberEmailOf(tx, actorId), actorId, source: "member" });
        });
      },
    ],
    // Waitlist sign-ups who ticked "also send me the newsletter": confirming the waitlist email confirms this too.
    "waitlist.confirmed": [
      async (event, { db }) => {
        if (event.payload.newsletter !== true) return;
        await nl.addConfirmed(db, { communityId: event.communityId, email: str(event.payload.email), source: "waitlist" });
      },
    ],
    "purchase.completed": [onPurchase],
    "purchase.refunded": [onRefund],
    "actor.deleted": [
      async (event, { db }) => {
        await nl.forgetPerson(db, event.communityId, str(event.actorId) ?? undefined, nl.normalizeEmail(str(event.payload.email)));
      },
    ],
  },
  scheduled: [
    { name: "confirmation emails", everyMs: 5_000, run: (deps) => nl.sendConfirmations(deps) },
    { name: "broadcasts", everyMs: 5_000, run: (deps) => nl.deliverBroadcasts(deps) },
  ],
});

export { newsletterContract };
