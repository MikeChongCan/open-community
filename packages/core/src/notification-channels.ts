import { and, eq, inArray } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import {
  NOTIFICATION_CATEGORY_INFO,
  notificationTypeInfo,
  type NotificationCategory,
  type NotificationChannels,
} from "@terminus/contract/notification-types";
import type { Tx } from "./audit";

const { notificationDefaults, notificationPreferences, notificationSettings } = schema;

type Conn = Db | Tx;
export type PrefRow = { scope: "category" | "space"; key: string };

export const NO_CHANNELS: NotificationChannels = { inApp: false, email: false, push: false };
export const channelsOf = (r: NotificationChannels): NotificationChannels => ({ inApp: r.inApp, email: r.email, push: r.push });

/** The row of the matrix a notification falls under: new posts by space, everything else by category. */
export function preferenceRow(category: NotificationCategory, spaceId?: string | null): PrefRow {
  return category === "new_posts" && spaceId ? { scope: "space", key: spaceId } : { scope: "category", key: category };
}

/**
 * The community's default for a row: what the admin set for it, else (for a space) what the admin set for
 * new posts in general, else the built-in default of the category.
 */
export async function communityDefaults(db: Conn, communityId: string, rows: PrefRow[]) {
  const set = await db.select().from(notificationDefaults).where(eq(notificationDefaults.communityId, communityId));
  const byKey = new Map(set.map((d) => [`${d.scope}:${d.key}`, channelsOf(d)]));
  const result = new Map<string, { channels: NotificationChannels; custom: boolean }>();
  for (const row of rows) {
    const own = byKey.get(`${row.scope}:${row.key}`);
    const category = row.scope === "space" ? "new_posts" : (row.key as NotificationCategory);
    const fallback = (row.scope === "space" ? byKey.get("category:new_posts") : undefined) ?? NOTIFICATION_CATEGORY_INFO[category].defaults;
    result.set(`${row.scope}:${row.key}`, { channels: own ?? fallback, custom: !!own });
  }
  return result;
}

/** Each member's switches; members who never changed them get the defaults. */
export async function settingsOf(db: Conn, actorIds: string[]) {
  const rows = actorIds.length ? await db.select().from(notificationSettings).where(inArray(notificationSettings.actorId, actorIds)) : [];
  const byId = new Map(rows.map((r) => [r.actorId, r]));
  return (id: string) => byId.get(id) ?? { actorId: id, allOff: false, emailUnsubscribed: false, dailySummary: true, weeklyDigest: true };
}

/**
 * Which channels a notification of `type` reaches each recipient on. Mandatory (system) types always reach the
 * inbox and email; their push follows the member's row (and "turn everything off"). Optional types follow the
 * member's row (or the community default), and nothing at all once everything is off. Agents only get in-app.
 */
export async function deliveryChannels(
  db: Conn,
  recipients: { id: string; communityId: string; kind: "human" | "agent" }[],
  type: string,
  spaceId?: string | null,
) {
  const info = notificationTypeInfo(type);
  const row = preferenceRow(info.category, spaceId);
  const ids = recipients.map((r) => r.id);
  const [overrides, settings] = await Promise.all([
    ids.length
      ? db
          .select()
          .from(notificationPreferences)
          .where(and(inArray(notificationPreferences.actorId, ids), eq(notificationPreferences.scope, row.scope), eq(notificationPreferences.key, row.key)))
      : [],
    settingsOf(db, ids),
  ]);
  const own = new Map(overrides.map((o) => [o.actorId, channelsOf(o)]));
  const defaults = new Map<string, NotificationChannels>();
  for (const communityId of new Set(recipients.map((r) => r.communityId))) {
    defaults.set(communityId, (await communityDefaults(db, communityId, [row])).get(`${row.scope}:${row.key}`)!.channels);
  }
  const result = new Map<string, NotificationChannels>();
  for (const r of recipients) {
    const chosen = own.get(r.id) ?? defaults.get(r.communityId)!;
    const s = settings(r.id);
    let channels: NotificationChannels;
    if (info.mandatory) channels = { inApp: true, email: true, push: chosen.push && !s.allOff };
    else if (s.allOff) channels = NO_CHANNELS;
    else channels = { ...chosen, email: chosen.email && !s.emailUnsubscribed };
    if (r.kind === "agent") channels = { inApp: channels.inApp, email: false, push: false };
    result.set(r.id, channels);
  }
  return result;
}
