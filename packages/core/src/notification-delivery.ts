import { actorLanguages, type EmailLanguage } from "./email-language";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import { notificationText, notificationTypeInfo } from "@terminus/contract/notification-types";
import { withActionLink, type SendEmail } from "./email";
import { absoluteWebLink } from "./web-links";
import type { EventHandlers } from "./events";
import { unsubscribeToken, type UnsubscribeList } from "./notification-prefs";

const { actors, chatMessages, chatParticipants, communities, notifications, pushTokens, users } = schema;

// --- Push -----------------------------------------------------------------------------------------

export type PushMessage = { to: string; title: string; body: string; data: Record<string, unknown>; badge?: number };
/** Per message: delivered, or why not. `unregistered` tokens are forgotten. */
export type PushResult = { token: string; ok: boolean; unregistered?: boolean; error?: string };

/** Where push notifications go. Expo's push API in production; logged in development and tests. */
export interface PushSender {
  send(messages: PushMessage[]): Promise<PushResult[]>;
}

export const logPushSender: PushSender = {
  async send(messages) {
    for (const m of messages) console.log(`[push] to=${m.to} ${m.title}: ${m.body}`);
    return messages.map((m) => ({ token: m.to, ok: true }));
  },
};

/** Expo's push service (https://exp.host/--/api/v2/push/send), at most 100 messages a request. */
export function expoPushSender(opts: { accessToken?: string; fetch?: typeof fetch } = {}): PushSender {
  const doFetch = opts.fetch ?? fetch;
  return {
    async send(messages) {
      const results: PushResult[] = [];
      for (let i = 0; i < messages.length; i += 100) {
        const chunk = messages.slice(i, i + 100);
        const res = await doFetch("https://exp.host/--/api/v2/push/send", {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            ...(opts.accessToken ? { authorization: `Bearer ${opts.accessToken}` } : {}),
          },
          body: JSON.stringify(chunk.map((m) => ({ ...m, sound: "default" }))),
        });
        if (!res.ok) throw new Error(`Expo push failed: ${res.status} ${await res.text()}`);
        const { data } = (await res.json()) as { data: { status: "ok" | "error"; message?: string; details?: { error?: string } }[] };
        chunk.forEach((m, j) => {
          const ticket = data[j];
          results.push(
            ticket?.status === "ok"
              ? { token: m.to, ok: true }
              : { token: m.to, ok: false, unregistered: ticket?.details?.error === "DeviceNotRegistered", error: ticket?.message },
          );
        });
      }
      return results;
    },
  };
}

// --- Delivery -------------------------------------------------------------------------------------

export type DeliveryDeps = {
  /** The auth package's email hook (logs in development). */
  sendEmail?: SendEmail;
  push?: PushSender;
  /** Public URL of the web app, for links. */
  webUrl?: string;
  /** Signs unsubscribe links. Without it emails carry no one-click link. */
  secret?: string;
};

type NotificationRow = typeof notifications.$inferSelect;

/** Where a notification leads in the web app. */
export function notificationPath(n: Pick<NotificationRow, "subjectType" | "subjectId" | "data">) {
  if (n.subjectType === "post") return `/posts/${n.subjectId}`;
  if (n.subjectType === "event") return `/events/${n.subjectId}`;
  if (typeof n.data.postId === "string") return `/posts/${n.data.postId}`;
  if (n.subjectType === "message" && typeof n.data.roomId === "string") return `/messages/${n.data.roomId}`;
  if (n.subjectType === "member") return "/leaderboard";
  return "/notifications";
}

/** The footer of every email we send: app links are omitted when the community web URL is unavailable. */
export function emailFooter(deps: DeliveryDeps, actorId: string, list: UnsubscribeList | null, language: EmailLanguage = "zh-CN") {
  const lines = ["—"];
  const settingsUrl = absoluteWebLink(deps.webUrl, "/settings/notifications");
  if (settingsUrl) lines.push(language === "en" ? `Notification settings: ${settingsUrl}` : `管理通知：${settingsUrl}`);
  const unsubscribeUrl = list && deps.secret ? absoluteWebLink(deps.webUrl, `/unsubscribe/${unsubscribeToken(deps.secret, actorId, list)}`) : undefined;
  if (unsubscribeUrl) lines.push(language === "en" ? `Don't want these emails? Unsubscribe in one click: ${unsubscribeUrl}` : `不想再收到这类邮件？一键退订：${unsubscribeUrl}`);
  return lines.join("\n");
}

/** The List-Unsubscribe target of optional mail: the API's one-click POST endpoint (served on the web origin). */
export function oneClickUnsubscribeUrl(deps: DeliveryDeps, actorId: string, list: UnsubscribeList | null) {
  return list && deps.secret ? absoluteWebLink(deps.webUrl, `/api/public/unsubscribe/${unsubscribeToken(deps.secret, actorId, list)}`) : undefined;
}

/** A member's email address: their profile's, else their sign-in account's. */
export async function emailAddresses(db: Db, actorIds: string[]) {
  if (actorIds.length === 0) return new Map<string, string>();
  const rows = await db
    .select({ id: actors.id, email: actors.email, userEmail: users.email })
    .from(actors)
    .leftJoin(users, eq(users.id, actors.userId))
    .where(inArray(actors.id, actorIds));
  return new Map(rows.flatMap((r) => (r.email ?? r.userEmail ? [[r.id, (r.email ?? r.userEmail)!] as const] : [])));
}

function describe(n: NotificationRow, actorName: string | null, language: EmailLanguage) {
  // Event reminders carry their own (rendered) subject and body; an agent's say who sent them.
  if (typeof n.data.subject === "string") {
    const body = typeof n.data.body === "string" ? n.data.body : "";
    const by = typeof n.data.sentBy === "string" ? (language === "en" ? `\n\nSent by ${n.data.sentBy}` : `\n\n由 ${n.data.sentBy} 发送`) : "";
    return { headline: n.data.subject, detail: `${body}${by}` };
  }
  const label = notificationText(n.type, n.data, language);
  const headline = `${actorName ?? ""}${actorName ? " " : ""}${label}`;
  const detail = [n.data.spaceName, n.data.name, n.data.excerpt, n.data.note].find((v): v is string => typeof v === "string" && !!v);
  return { headline, detail };
}

/**
 * Sends the email and push of the given notifications, once each: a notification is claimed (stamped) before
 * it is sent, and un-stamped if sending throws so the outbox retries it. Email is skipped once the
 * notification was read in the app.
 */
export async function deliverNotifications(db: Db, ids: string[], deps: DeliveryDeps) {
  if (ids.length === 0) return { emailed: 0, pushed: 0 };
  const rows = await db.select().from(notifications).where(inArray(notifications.id, ids));
  if (rows.length === 0) return { emailed: 0, pushed: 0 };
  // A room can be muted after its notification entered the outbox. Mentions bypass mute.
  const silenced = await db.select({ id: notifications.id }).from(notifications)
    .innerJoin(chatMessages, eq(chatMessages.id, notifications.subjectId))
    .innerJoin(chatParticipants, and(eq(chatParticipants.roomId, chatMessages.roomId), eq(chatParticipants.actorId, notifications.recipientId)))
    .where(and(inArray(notifications.id, ids), eq(notifications.subjectType, "message"), isNotNull(chatParticipants.mutedAt)));
  const mutedIds = new Set(silenced.map((n) => n.id));
  const people = await db
    .select({ id: actors.id, displayName: actors.displayName, communityId: actors.communityId, communityName: communities.name })
    .from(actors)
    .innerJoin(communities, eq(communities.id, actors.communityId))
    .where(inArray(actors.id, [...new Set(rows.flatMap((n) => [n.recipientId, ...(n.actorId ? [n.actorId] : [])]))]));
  const person = new Map(people.map((p) => [p.id, p]));
  const addresses = await emailAddresses(db, rows.filter((n) => n.email).map((n) => n.recipientId));
  const languages = await actorLanguages(db, rows.map((n) => n.recipientId));
  let emailed = 0;
  let pushed = 0;
  for (const n of rows) {
    if (mutedIds.has(n.id) && n.category !== "mentions") continue;
    const language = languages.get(n.recipientId) ?? "zh-CN";
    const { headline, detail } = describe(n, n.actorId ? (person.get(n.actorId)?.displayName ?? null) : null, language);
    const communityId = person.get(n.recipientId)?.communityId;
    // The link names the recipient's community: someone in several opens it there, whichever one they last used.
    const link = absoluteWebLink(deps.webUrl, `${notificationPath(n)}${communityId ? `?community=${communityId}` : ""}`);
    if (n.email && !n.emailedAt) {
      const [claimed] = await db
        .update(notifications)
        .set({ emailedAt: new Date() })
        .where(and(eq(notifications.id, n.id), isNull(notifications.emailedAt)))
        .returning();
      const to = addresses.get(n.recipientId);
      if (claimed && !claimed.readAt && to && deps.sendEmail) {
        const list = notificationTypeInfo(n.type).mandatory ? null : "email";
        try {
          await deps.sendEmail({
            to,
            language,
            subject: headline,
            text: [headline, ...(link ? withActionLink(detail ?? "", language === "en" ? "View" : "查看", link, language) : detail ? detail.split("\n") : []), "", emailFooter(deps, n.recipientId, list, language)].join("\n"),
            communityId: person.get(n.recipientId)?.communityId,
            unsubscribeUrl: oneClickUnsubscribeUrl(deps, n.recipientId, list),
          });
          emailed++;
        } catch (error) {
          await db.update(notifications).set({ emailedAt: null }).where(eq(notifications.id, n.id));
          throw error;
        }
      }
    }
    if (n.push && !n.pushedAt) {
      const [claimed] = await db
        .update(notifications)
        .set({ pushedAt: new Date() })
        .where(and(eq(notifications.id, n.id), isNull(notifications.pushedAt)))
        .returning();
      if (!claimed || !deps.push) continue;
      const devices = await db.select({ token: pushTokens.token }).from(pushTokens).where(eq(pushTokens.actorId, n.recipientId));
      if (devices.length === 0) continue;
      const title = person.get(n.recipientId)?.communityName ?? "Terminus";
      const data = { notificationId: n.id, type: n.type, path: notificationPath(n), communityId };
      try {
        const [unread] = await db.select({ count: sql<number>`count(*)::int` }).from(notifications)
          .where(and(
            eq(notifications.recipientId, n.recipientId), eq(notifications.inApp, true), isNull(notifications.readAt),
            // Keep old ordinary notifications from a now-muted room out of the device badge too.
            sql`not exists (
              select 1 from ${chatMessages} m
              join ${chatParticipants} p on p.room_id = m.room_id
              where ${notifications.subjectType} = 'message' and m.id = ${notifications.subjectId}
                and p.actor_id = ${notifications.recipientId} and p.muted_at is not null
                and ${notifications.category} <> 'mentions'
            )`,
          ));
        const results = await deps.push.send(devices.map((d) => ({ to: d.token, title, body: detail ? `${headline}${language === "en" ? ": " : "："}${detail}` : headline, data, badge: unread?.count ?? 0 })));
        const gone = results.filter((r) => r.unregistered).map((r) => r.token);
        if (gone.length) await db.delete(pushTokens).where(inArray(pushTokens.token, gone));
        if (results.some((r) => r.ok)) pushed++;
      } catch (error) {
        await db.update(notifications).set({ pushedAt: null }).where(eq(notifications.id, n.id));
        throw error;
      }
    }
  }
  return { emailed, pushed };
}

/** Core outbox handlers run by the worker: email and push for new notifications. */
export function notificationEventHandlers(deps: DeliveryDeps): EventHandlers {
  return {
    "notification.created": [
      async (event, { db }) => {
        const ids = event.payload.notificationIds;
        await deliverNotifications(db, Array.isArray(ids) ? (ids as string[]) : [], deps);
      },
    ],
  };
}
