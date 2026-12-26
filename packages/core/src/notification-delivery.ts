import { translate } from "@terminus/i18n/server";
import type { Viewer } from "./context";
import { actorLanguages, type EmailLanguage } from "./email-language";
import { and, asc, eq, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import { notificationText, notificationTypeInfo } from "@terminus/contract/notification-types";
import { withActionLink, type SendEmail } from "./email";
import { deploymentBrand } from "./brand";
import { absoluteWebLink } from "./web-links";
import type { EventHandlers } from "./events";
import { unsubscribeToken, type UnsubscribeList } from "./notification-prefs";
import { formatEventTime } from "./event-calendar";
import { notify, type Tx } from "./audit";
import { unreadNotifications } from "./notifications";
import { namingHiddenAuthorTo, withoutActor } from "./post-privacy";

const { accessGroups, actors, chatMessages, chatParticipants, communities, notifications, pushTickets, pushTokens, spaces, users } = schema;

// --- Push -----------------------------------------------------------------------------------------

export type PushMessage = { to: string; title: string; body: string; data: Record<string, unknown>; badge?: number };
/** Per message: accepted (with the ticket whose receipt tells the final outcome), or why not. `unregistered` tokens are forgotten. */
export type PushResult = { token: string; ok: boolean; ticketId?: string; unregistered?: boolean; error?: string };
/** A ticket's final outcome, once the push service has one. */
export type PushReceipt = { ok: boolean; unregistered?: boolean; error?: string };

/** Where push notifications go. Expo's push API in production; logged in development and tests. */
export interface PushSender {
  send(messages: PushMessage[]): Promise<PushResult[]>;
  /** Receipts of earlier tickets; tickets without one yet are left out. */
  receipts?(ticketIds: string[]): Promise<Map<string, PushReceipt>>;
}

export const logPushSender: PushSender = {
  async send(messages) {
    for (const m of messages) console.log(`[push] to=${m.to} ${m.title}: ${m.body}`);
    return messages.map((m) => ({ token: m.to, ok: true }));
  },
};

/** One worker loop runs every task, so a stalled Expo request must not hold it. */
const EXPO_TIMEOUT_MS = 15_000;

/** Expo's push service (https://exp.host/--/api/v2/push/send), at most 100 messages a request. */
export function expoPushSender(opts: { accessToken?: string; fetch?: typeof fetch } = {}): PushSender {
  const doFetch = opts.fetch ?? fetch;
  const headers = {
    accept: "application/json",
    "content-type": "application/json",
    ...(opts.accessToken ? { authorization: `Bearer ${opts.accessToken}` } : {}),
  };
  return {
    async send(messages) {
      const results: PushResult[] = [];
      for (let i = 0; i < messages.length; i += 100) {
        const chunk = messages.slice(i, i + 100);
        const res = await doFetch("https://exp.host/--/api/v2/push/send", {
          method: "POST",
          headers,
          body: JSON.stringify(chunk.map((m) => ({ ...m, sound: "default" }))),
          signal: AbortSignal.timeout(EXPO_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`Expo push failed: ${res.status} ${await res.text()}`);
        const { data } = (await res.json()) as { data: { status: "ok" | "error"; id?: string; message?: string; details?: { error?: string } }[] };
        chunk.forEach((m, j) => {
          const ticket = data[j];
          results.push(
            ticket?.status === "ok"
              ? { token: m.to, ok: true, ticketId: ticket.id }
              : { token: m.to, ok: false, unregistered: ticket?.details?.error === "DeviceNotRegistered", error: ticket?.message },
          );
        });
      }
      return results;
    },
    async receipts(ticketIds) {
      const out = new Map<string, PushReceipt>();
      for (let i = 0; i < ticketIds.length; i += 300) {
        const res = await doFetch("https://exp.host/--/api/v2/push/getReceipts", {
          method: "POST",
          headers,
          body: JSON.stringify({ ids: ticketIds.slice(i, i + 300) }),
          signal: AbortSignal.timeout(EXPO_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`Expo push receipts failed: ${res.status} ${await res.text()}`);
        const { data } = (await res.json()) as { data?: Record<string, { status: "ok" | "error"; message?: string; details?: { error?: string } }> };
        for (const [id, r] of Object.entries(data ?? {})) {
          out.set(id, r.status === "ok" ? { ok: true } : { ok: false, unregistered: r.details?.error === "DeviceNotRegistered", error: r.message });
        }
      }
      return out;
    },
  };
}

/** Expo has receipts about 15 minutes after a send and drops them after 24 hours. */
const RECEIPT_DELAY_MS = 15 * 60_000;
const RECEIPT_TTL_MS = 24 * 3_600_000;

/**
 * Reads the receipts of push tickets old enough to have one, and forgets the devices Apple or Google report as no
 * longer registered (the app was uninstalled or notifications were revoked). Tickets with a receipt, and those past
 * Expo's 24 hours, are dropped; the rest wait for the next run.
 */
export async function checkPushReceipts(db: Db, push: PushSender, now = new Date()) {
  if (!push.receipts) return { checked: 0, forgotten: 0 };
  const due = await db
    .select()
    .from(pushTickets)
    .where(lte(pushTickets.createdAt, new Date(now.getTime() - RECEIPT_DELAY_MS)))
    .orderBy(asc(pushTickets.createdAt))
    .limit(3000);
  if (due.length === 0) return { checked: 0, forgotten: 0 };
  const receipts = await push.receipts(due.map((t) => t.id));
  // A device registered again after the ticket (notifications turned back on) is no longer the one Apple or Google forgot.
  const gone = due.filter((t) => receipts.get(t.id)?.unregistered);
  const forgotten = gone.length
    ? await db.delete(pushTokens).where(or(...gone.map((t) => and(eq(pushTokens.token, t.token), lte(pushTokens.lastSeenAt, t.createdAt))))).returning({ token: pushTokens.token })
    : [];
  const expired = now.getTime() - RECEIPT_TTL_MS;
  const done = due.filter((t) => receipts.has(t.id) || t.createdAt.getTime() < expired).map((t) => t.id);
  if (done.length) await db.delete(pushTickets).where(inArray(pushTickets.id, done));
  return { checked: receipts.size, forgotten: forgotten.length };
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
  if (n.subjectType === "course") return `/courses/${n.subjectId}`;
  return "/notifications";
}

/**
 * What a push is about, for the apps to open the same screen their notification list does (`path` alone cannot name
 * a comment). Only the ids the apps route by, never the notification's text.
 */
export function pushTarget(n: Pick<NotificationRow, "subjectType" | "subjectId" | "data">) {
  const route: Record<string, string | boolean> = {};
  for (const key of ["postId", "roomId", "parentId", "courseId", "lessonId", "firstReply"]) {
    const value = n.data[key];
    if (typeof value === "string" || typeof value === "boolean") route[key] = value;
  }
  return { subjectType: n.subjectType, subjectId: n.subjectId, route };
}

/** The footer of every email we send: app links are omitted when the community web URL is unavailable. */
export function emailFooter(deps: DeliveryDeps, actorId: string, list: UnsubscribeList | null, language: EmailLanguage = "en") {
  const lines = ["—"];
  const settingsUrl = absoluteWebLink(deps.webUrl, "/settings/notifications");
  if (settingsUrl) lines.push(translate(language, /* i18n */ { id: "Notification settings: {link}", comment: "Email footer" }, { link: settingsUrl }));
  const unsubscribeUrl = list && deps.secret ? absoluteWebLink(deps.webUrl, `/unsubscribe/${unsubscribeToken(deps.secret, actorId, list)}`) : undefined;
  if (unsubscribeUrl) lines.push(translate(language, /* i18n */ { id: "Don't want these emails? Unsubscribe in one click: {link}", comment: "Email footer" }, { link: unsubscribeUrl }));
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

/** A notification's label (what happened, e.g. "liked your post") in a language. */
export const notificationLabel = (language: EmailLanguage, type: string, data?: Record<string, unknown>) => translate(language, notificationText(type, data));

/** Stands in for a person whose name is unknown, or hidden from the reader. */
export const someone = (language: EmailLanguage) => translate(language, /* i18n */ { id: "Someone", comment: "Stands in for whoever did something, when their name is unknown" });

/** "Ada liked your post": who did it, then the notification's label; just the label when nobody did. */
export const notificationHeadline = (language: EmailLanguage, actorName: string | null, type: string, data?: Record<string, unknown>) => {
  const action = notificationLabel(language, type, data);
  return actorName ? translate(language, /* i18n */ { id: "{name} {action}", comment: "Notification headline: a member's name, then what they did (e.g. 'liked your post')" }, { name: actorName, action }) : action;
};

function eventNotificationDetail(data: Record<string, unknown>, language: EmailLanguage): string | undefined {
  if (typeof data.startsAt !== "string") return undefined;
  const at = new Date(data.startsAt);
  if (Number.isNaN(at.getTime())) return undefined;
  const tz = typeof data.timezone === "string" && data.timezone ? data.timezone : "UTC";
  const event = typeof data.eventTitle === "string" && data.eventTitle ? data.eventTitle : translate(language, /* i18n */ { id: "Event", comment: "Title of an event that has none" });
  return translate(language, /* i18n */ { id: "{event} ({time})", comment: "An event's title, then when it starts" }, { event, time: formatEventTime(at, tz, { withZone: true, locale: language }) });
}

export function describeNotification(n: Pick<NotificationRow, "type" | "data">, actorName: string | null, language: EmailLanguage) {
  // Event reminders carry their own (rendered) subject and body; an agent's say who sent them.
  if (typeof n.data.subject === "string") {
    const body = typeof n.data.body === "string" ? n.data.body : "";
    const by = typeof n.data.sentBy === "string" ? `\n\n${translate(language, /* i18n */ { id: "Sent by {name}", comment: "Under an event reminder sent by an agent or a host" }, { name: n.data.sentBy })}` : "";
    return { headline: n.data.subject, detail: `${body}${by}` };
  }
  const headline = notificationHeadline(language, actorName, n.type, n.data);
  if (n.type === "subscription.cancel_failed" || n.type === "subscription.review_after_deletion") return { headline, detail: [n.data.subscriptionId, n.data.link].filter((v): v is string => typeof v === "string" && !!v).join("\n") };
  const detail = [n.data.spaceName, eventNotificationDetail(n.data, language), n.data.name, n.data.excerpt, n.data.note].find((v): v is string => typeof v === "string" && !!v);
  return { headline, detail };
}

/** Of these notifications, the ones about a message in a room their recipient muted. Mentions get through a mute. */
async function inMutedRooms(db: Db, rows: NotificationRow[]) {
  const ids = rows.filter((n) => n.subjectType === "message" && n.category !== "mentions").map((n) => n.id);
  if (ids.length === 0) return new Set<string>();
  const muted = await db
    .select({ id: notifications.id })
    .from(notifications)
    .innerJoin(chatMessages, eq(chatMessages.id, notifications.subjectId))
    .innerJoin(chatParticipants, and(eq(chatParticipants.roomId, chatMessages.roomId), eq(chatParticipants.actorId, notifications.recipientId)))
    .where(and(inArray(notifications.id, ids), isNotNull(chatParticipants.mutedAt)));
  return new Set(muted.map((n) => n.id));
}

/** The number on the app's icon: the unread notifications the member's list shows, less old ones from a room muted since. */
async function appBadge(db: Db, viewer: Viewer) {
  const unread = await unreadNotifications({ db, viewer });
  return unread.length - (await inMutedRooms(db, unread)).size;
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
  // A room can be muted after its notification entered the outbox.
  const muted = await inMutedRooms(db, rows);
  const people = await db
    .select({ id: actors.id, displayName: actors.displayName, kind: actors.kind, role: actors.role, communityId: actors.communityId, communityName: communities.name })
    .from(actors)
    .innerJoin(communities, eq(communities.id, actors.communityId))
    .where(inArray(actors.id, [...new Set(rows.flatMap((n) => [n.recipientId, ...(n.actorId ? [n.actorId] : [])]))]));
  const person = new Map(people.map((p) => [p.id, p]));
  const addresses = await emailAddresses(db, rows.filter((n) => n.email).map((n) => n.recipientId));
  const languages = await actorLanguages(db, rows.map((n) => n.recipientId));
  // An admin may have hidden the post's author by now: the name then stays out of the email and the push too.
  const secret = await namingHiddenAuthorTo(db, rows.flatMap((n) => (person.has(n.recipientId) ? [{ ...n, reader: person.get(n.recipientId)! }] : [])));
  let emailed = 0;
  let pushed = 0;
  for (const n of rows) {
    // "Someone you follow posted" names the author by reaching their followers.
    if (secret.has(n.id) && n.type === "member.posted") continue;
    if (muted.has(n.id)) continue;
    const language = languages.get(n.recipientId) ?? "en";
    const { headline, detail } = secret.has(n.id) ? describeNotification(withoutActor(n), someone(language), language) : describeNotification(n, n.actorId ? (person.get(n.actorId)?.displayName ?? null) : null, language);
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
            text: [headline, ...(link ? withActionLink(detail ?? "", translate(language, /* i18n */ { id: "View", comment: "Email button that opens the notification" }), link, language) : detail ? detail.split("\n") : []), "", emailFooter(deps, n.recipientId, list, language)].join("\n"),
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
      const title = person.get(n.recipientId)?.communityName ?? deploymentBrand().name;
      const data = { notificationId: n.id, type: n.type, path: notificationPath(n), communityId, ...pushTarget(n) };
      try {
        const badge = await appBadge(db, person.get(n.recipientId)!);
        const results = await deps.push.send(devices.map((d) => ({ to: d.token, title, body: detail ? translate(language, /* i18n */ { id: "{headline}: {detail}", comment: "Push notification body: what happened, then an excerpt" }, { headline, detail }) : headline, data, badge })));
        const gone = results.filter((r) => r.unregistered).map((r) => r.token);
        if (gone.length) await db.delete(pushTokens).where(inArray(pushTokens.token, gone));
        const tickets = results.flatMap((r) => (r.ticketId ? [{ id: r.ticketId, token: r.token }] : []));
        if (tickets.length) await db.insert(pushTickets).values(tickets).onConflictDoNothing();
        if (results.some((r) => r.ok)) pushed++;
      } catch (error) {
        await db.update(notifications).set({ pushedAt: null }).where(eq(notifications.id, n.id));
        throw error;
      }
    }
  }
  return { emailed, pushed };
}

/**
 * The buyer hears in the app and on their phone that a purchase went through (`purchase.completed`, emitted once per
 * fulfilled purchase by the payment module). Never by email: the payment module sends its own receipt.
 */
async function notifyPurchaseCompleted(db: Db, event: { actorId: string; subjectType: string; subjectId: string; payload: Record<string, unknown> }) {
  if (!event.actorId) return;
  const orderId = typeof event.payload.orderId === "string" ? event.payload.orderId : null;
  if (orderId) {
    const [already] = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(eq(notifications.recipientId, event.actorId), eq(notifications.type, "purchase.completed"), sql`${notifications.data}->>'orderId' = ${orderId}`))
      .limit(1);
    if (already) return;
  }
  const [subject] =
    event.subjectType === "group"
      ? await db.select({ name: accessGroups.name }).from(accessGroups).where(eq(accessGroups.id, event.subjectId))
      : await db.select({ name: spaces.name }).from(spaces).where(eq(spaces.id, event.subjectId));
  await notify(db as unknown as Tx, {
    recipientIds: [event.actorId],
    actorId: null,
    type: "purchase.completed",
    subjectType: event.subjectType,
    subjectId: event.subjectId,
    data: { name: subject?.name ?? "", orderId },
    without: ["email"],
  });
}

/** Core outbox handlers run by the worker: email and push for new notifications. */
export function notificationEventHandlers(deps: DeliveryDeps): EventHandlers {
  return {
    "purchase.completed": [(event, { db }) => notifyPurchaseCompleted(db, event)],
    "notification.created": [
      async (event, { db }) => {
        const ids = event.payload.notificationIds;
        await deliverNotifications(db, Array.isArray(ids) ? (ids as string[]) : [], deps);
      },
    ],
  };
}
