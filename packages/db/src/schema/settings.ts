import { boolean, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { createdAt, id } from "./_shared";
import { actors } from "./community";

/**
 * Runtime settings of this instance (email, storage, payments, brand), edited by admins in the app or over MCP.
 * One row per setting key (e.g. `email.provider`). Secret values are stored AES-256-GCM encrypted with
 * SETTINGS_ENCRYPTION_KEY (`encrypted`); environment variables always win over these rows (see `settings.ts` in core).
 */
export const instanceSettings = pgTable("instance_settings", {
  key: text().primaryKey(),
  /** Plain text, or `v1:<iv>:<tag>:<ciphertext>` (base64url) when `encrypted`. */
  value: text().notNull(),
  encrypted: boolean().notNull().default(false),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid().references(() => actors.id, { onDelete: "set null" }),
});

/** Who changed which setting and when (never the value). */
export const instanceSettingsAudit = pgTable(
  "instance_settings_audit",
  {
    id: id(),
    key: text().notNull(),
    /** `set` or `clear`. */
    action: text().notNull(),
    actorId: uuid().references(() => actors.id, { onDelete: "set null" }),
    /** How the change came in: `app` (web/REST), `mcp` (an MCP client), `api_key`. */
    via: text().notNull(),
    /** The OAuth client (MCP) that made the change, when there was one. */
    clientId: text(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.createdAt), index().on(t.key, t.createdAt)],
);

/**
 * Addresses that bounced permanently or complained (SES via SNS, Resend webhooks): mail to them is not sent again.
 * Keyed by the lowercased address.
 */
export const emailSuppressions = pgTable("email_suppressions", {
  email: text().primaryKey(),
  /** `bounce` or `complaint`. */
  reason: text().notNull(),
  /** `ses` or `resend`. */
  provider: text().notNull(),
  detail: text(),
  createdAt: createdAt(),
});
