import { and, count, eq, gte, inArray, sql } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import { notificationTypeInfo } from "@terminus/contract/notification-types";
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
  await tx.insert(schema.auditLog).values({
    communityId: ctx.viewer.communityId,
    actorId: ctx.viewer.id,
    viaAgentId: ctx.viewer.viaAgentId,
    action,
    subjectType,
    subjectId,
    payload,
  });
  await tx.insert(schema.outboxEvents).values({
    type: action,
    payload: { ...payload, subjectType, subjectId, actorId: ctx.viewer.id, communityId: ctx.viewer.communityId },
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
    actorId: string;
    type: string;
    subjectType: string;
    subjectId: string;
    data?: Record<string, unknown>;
    spaceId?: string;
  },
) {
  const ids = [...new Set(input.recipientIds)].filter((id) => id !== input.actorId);
  if (ids.length === 0) return;
  const recipients = await tx
    .select({ id: schema.actors.id, communityId: schema.actors.communityId, kind: schema.actors.kind })
    .from(schema.actors)
    .where(inArray(schema.actors.id, ids));
  const channels = await deliveryChannels(tx, recipients, input.type, input.spaceId);
  const { category } = notificationTypeInfo(input.type);
  const rows = recipients
    .map((r) => ({ recipient: r, ...channels.get(r.id)! }))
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
