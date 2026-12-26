import { and, count, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import { notificationTypeInfo, type NotificationChannel } from "@terminus/contract/notification-types";
import { closedEvents, silencedByBlocks } from "./blocks";
import { namingHiddenAuthorTo } from "./post-privacy";
import { deliveryChannels } from "./notification-channels";
import { DomainError, type Ctx } from "./context";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export async function audit(
  ctx: Ctx,
  tx: Tx,
  action: string,
  subjectType: string,
  subjectId: string,
  payload: Record<string, unknown> = {},
) {
  await assertAgentQuota(ctx, tx);
  await recordAudit(tx, { communityId: ctx.viewer.communityId, actorId: ctx.viewer.id, viaAgentId: ctx.viewer.viaAgentId, via: ctx.via }, action, subjectType, subjectId, payload);
}

/**
 * The audit row and its outbox event, for a write made by `who`: a member (`actorId`), or the deployment's operator
 * (`actorId: null`, `via: "cli"`), who acts from the server as nobody in the community. Procedures go through `audit`
 * (which also counts an agent's quota); the operator's own writes (see operator.ts) come here directly.
 */
export async function recordAudit(
  tx: Tx,
  who: { communityId: string; actorId: string | null; viaAgentId?: string | null; via?: "mcp" | "cli" | null },
  action: string,
  subjectType: string,
  subjectId: string,
  payload: Record<string, unknown> = {},
) {
  const via = who.via ?? null;
  await tx.insert(schema.auditLog).values({ communityId: who.communityId, actorId: who.actorId, viaAgentId: who.viaAgentId, via, action, subjectType, subjectId, payload });
  await tx.insert(schema.outboxEvents).values({
    type: action,
    payload: { ...payload, subjectType, subjectId, actorId: who.actorId, communityId: who.communityId, ...(via ? { via } : {}) },
  });
}

/** Transactions already checked against the agent's quota: one action may write several audit rows. */
const quotaChecked = new WeakSet<object>();

/**
 * An agent's daily write quota (admins set it; UTC days): every write is audited, so the audit log counts them.
 * Checked once per transaction, before its first audit row.
 */
async function assertAgentQuota(ctx: Ctx, tx: Tx) {
  const quota = ctx.viewer.kind === "agent" ? ctx.viewer.agent?.dailyQuota : null;
  if (quota == null || quotaChecked.has(tx)) return;
  quotaChecked.add(tx);
  const [row] = await tx
    .select({ n: count() })
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.actorId, ctx.viewer.id), gte(schema.auditLog.createdAt, sql`date_trunc('day', now() at time zone 'utc') at time zone 'utc'`)));
  if ((row?.n ?? 0) >= quota) throw new DomainError("TOO_MANY_REQUESTS", `This agent reached its daily quota of ${quota} actions`, "AGENT_DAILY_QUOTA_REACHED", { quota });
}

/**
 * Tells people about something, on the channels each chose for this type (see `deliveryChannels`). The in-app
 * row is written here; email and push are recorded on it and delivered by the worker from the outbox
 * (`notification.created`). `spaceId` is the space whose new-post preferences apply.
 */
export async function notify(
  tx: Tx,
  input: {
    recipientIds: string[];
    /** Null: the system (nobody did it). */
    actorId: string | null;
    type: string;
    subjectType: string;
    subjectId: string;
    data?: Record<string, unknown>;
    spaceId?: string;
    /** Channels this notification never uses (e.g. email, when the caller already sent its own). */
    without?: NotificationChannel[];
  },
) {
  const { category } = notificationTypeInfo(input.type);
  let ids = [...new Set(input.recipientIds)].filter((id) => id !== input.actorId);
  if (input.actorId && ids.length && silencedByBlocks(category)) {
    const blockers = await tx
      .select({ id: schema.actors.id, kind: schema.actors.kind, role: schema.actors.role })
      .from(schema.actorBlocks)
      .innerJoin(schema.actors, eq(schema.actors.id, schema.actorBlocks.blockerId))
      .where(and(eq(schema.actorBlocks.blockedId, input.actorId), inArray(schema.actorBlocks.blockerId, ids)));
    // Whoever may not know that the actor wrote the post hears about it anyway: silence would tell them.
    const unaware = await namingHiddenAuthorTo(tx, blockers.map((b) => ({ id: b.id, reader: b, actorId: input.actorId, subjectType: input.subjectType, subjectId: input.subjectId })));
    const silenced = new Set(blockers.map((b) => b.id).filter((id) => !unaware.has(id)));
    ids = ids.filter((id) => !silenced.has(id));
  }
  // An event closed to someone by a block sends them nothing, unless it is about a place they hold.
  if (input.subjectType === "event" && ids.length) {
    const closed = await closedEvents(tx, ids.map((readerId) => ({ readerId, eventId: input.subjectId })));
    ids = ids.filter((id) => {
      const rsvp = closed.get(`${id}:${input.subjectId}`);
      return rsvp === undefined || rsvp === "going" || rsvp === "waitlist";
    });
  }
  if (ids.length === 0) return;
  const recipients = await tx
    .select({ id: schema.actors.id, communityId: schema.actors.communityId, kind: schema.actors.kind })
    .from(schema.actors)
    // A deactivated member (a deleted account) hears about nothing any more.
    .where(and(inArray(schema.actors.id, ids), ne(schema.actors.status, "deactivated")));
  if (recipients.length === 0) return;
  const channels = await deliveryChannels(tx, recipients, input.type, input.spaceId);
  const off = new Set(input.without ?? []);
  const rows = recipients
    .map((r) => {
      const c = channels.get(r.id)!;
      return { recipient: r, inApp: c.inApp && !off.has("inApp"), email: c.email && !off.has("email"), push: c.push && !off.has("push") };
    })
    .filter((r) => r.inApp || r.email || r.push)
    .map(({ recipient, inApp, email, push }) => ({
      recipientId: recipient.id,
      actorId: input.actorId,
      type: input.type,
      category,
      spaceId: input.spaceId ?? null,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      data: input.data ?? {},
      inApp,
      email,
      push,
    }));
  if (rows.length === 0) return;
  const created = await tx.insert(schema.notifications).values(rows).returning({ id: schema.notifications.id, email: schema.notifications.email, push: schema.notifications.push });
  const outgoing = created.filter((n) => n.email || n.push).map((n) => n.id);
  if (outgoing.length === 0) return;
  await tx.insert(schema.outboxEvents).values({
    type: "notification.created",
    payload: {
      notificationIds: outgoing,
      notificationType: input.type,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      actorId: input.actorId,
      communityId: recipients[0]!.communityId,
    },
  });
}

export type { Tx };
