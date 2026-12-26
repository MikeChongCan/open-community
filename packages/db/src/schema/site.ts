import { type AnyPgColumn, boolean, index, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt } from "./_shared";
import { inviteLinks } from "./access";
import { users } from "./auth";
import { actors, communities } from "./community";

/**
 * The public site in front of the community: an admin-defined landing page per language, and the waitlist visitors join
 * while the site is in waitlist mode (`site.launchMode`, see the settings center).
 */

/**
 * One saved state of a landing page: the sanitized body HTML and CSS (scripts, handlers and off-allowlist resources
 * already stripped; Tailwind classes compiled to static CSS), the head fields and what sanitizing changed. Every save is a
 * new version; publishing points the page at one, so rolling back is publishing an older version.
 */
export const landingPageVersions = pgTable(
  "landing_page_versions",
  {
    id: id(),
    communityId: uuid()
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    /** A supported locale (`LOCALES` in @terminus/i18n). */
    locale: text().notNull(),
    /** The HTML as the admin sent it, kept for editing and saving again (never served: only the sanitized fields are). */
    source: text().notNull(),
    /** Sanitized body content, placeholders (`{{waitlist_form}}`, …) still in it: they are filled in per request. */
    html: text().notNull(),
    /** Sanitized CSS: allowlisted `@import`s first, then the page's own styles and compiled Tailwind utilities. */
    styles: text().notNull().default(""),
    title: text(),
    description: text(),
    ogImageUrl: text(),
    /** What sanitizing removed or changed, in English, for the admin who saved it. */
    warnings: jsonb().$type<string[]>().notNull().default([]),
    createdById: uuid().references(() => actors.id, { onDelete: "set null" }),
    note: text(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.communityId, t.locale, t.createdAt)],
);

/** A community's landing page in one language: the version visitors see (published) and the latest saved one (draft). */
export const landingPages = pgTable(
  "landing_pages",
  {
    communityId: uuid()
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    locale: text().notNull(),
    publishedVersionId: uuid().references(() => landingPageVersions.id, { onDelete: "set null" }),
    draftVersionId: uuid().references(() => landingPageVersions.id, { onDelete: "set null" }),
    publishedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.communityId, t.locale] })],
);

/**
 * pending: signed up, has not clicked the confirmation link; confirmed: waiting for an invitation (only these have a
 * position); invited: an email-bound invite link was sent; joined: signed up; removed: taken off by an admin.
 */
export const waitlistStatus = pgEnum("waitlist_status", ["pending", "confirmed", "invited", "joined", "removed"]);

/** Where a waitlist sign-up came from: the referring page and the campaign parameters of the landing page's address. */
export type WaitlistSource = {
  referrer?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_term?: string;
  utm_content?: string;
};

/**
 * What the sign-up request said about the person's browser and, from Cloudflare's headers, where their IP address is. For
 * telling people from bots: nothing here is verified. All but the country need the zone's
 * "Add visitor location headers" managed transform.
 */
export type WaitlistClient = {
  ip?: string;
  /** Two-letter code (`CF-IPCountry`). */
  country?: string;
  region?: string;
  regionCode?: string;
  city?: string;
  postalCode?: string;
  /** Two-letter code. */
  continent?: string;
  latitude?: string;
  longitude?: string;
  metroCode?: string;
  /** IANA time zone of the IP address. One that differs from `timezone` suggests a VPN or a bot. */
  ipTimezone?: string;
  /** IANA time zone the browser reported, by a script: missing without JavaScript. */
  timezone?: string;
  userAgent?: string;
  acceptLanguage?: string;
  /** The page the form was on, with its query. The outside site the person came from is `source.referrer`. */
  referer?: string;
  /** Cloudflare's id of the request, to find it in their logs. */
  cfRay?: string;
};

export const waitlistEntries = pgTable(
  "waitlist_entries",
  {
    id: id(),
    communityId: uuid()
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    /** Lowercased and trimmed. */
    email: text().notNull(),
    name: text(),
    /** The language the person signed up in: their emails use it. */
    locale: text().notNull(),
    source: jsonb().$type<WaitlistSource>().notNull().default({}),
    /** Null for entries from before this was recorded. */
    client: jsonb().$type<WaitlistClient>(),
    /** Short code in the person's share link (`/?ref=<code>`). */
    referralCode: text().notNull().unique(),
    referredById: uuid().references((): AnyPgColumn => waitlistEntries.id, { onDelete: "set null" }),
    status: waitlistStatus().notNull().default("pending"),
    /** Also subscribe to the newsletter once confirmed (when a newsletter module is installed). */
    newsletter: boolean().notNull().default(false),
    confirmationSentAt: timestamp({ withTimezone: true }),
    confirmedAt: timestamp({ withTimezone: true }),
    invitedAt: timestamp({ withTimezone: true }),
    /** The email-bound invite link sent to the person. */
    inviteId: uuid().references(() => inviteLinks.id, { onDelete: "set null" }),
    joinedAt: timestamp({ withTimezone: true }),
    userId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex().on(t.communityId, t.email), index().on(t.communityId, t.status, t.createdAt), index().on(t.referredById)],
);

/**
 * The tokens of the confirmation links sent to an entry (SHA-256; the token itself is only in the email). A new email
 * adds a token and leaves the earlier ones working, so someone resending the form cannot break the link in a person's
 * inbox: the newest few confirm while fresh, and any of them opens the person's status page.
 */
export const waitlistConfirmTokens = pgTable(
  "waitlist_confirm_tokens",
  {
    id: id(),
    entryId: uuid()
      .notNull()
      .references(() => waitlistEntries.id, { onDelete: "cascade" }),
    tokenHash: text().notNull().unique(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.entryId, t.createdAt)],
);

/** Public waitlist sign-up attempts per client (hashed address), for the rate limit; pruned by the worker. */
export const waitlistSignupAttempts = pgTable(
  "waitlist_signup_attempts",
  {
    id: id(),
    clientHash: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.clientHash, t.createdAt)],
);

/**
 * The two questions asked after someone posts the waitlist form. The token in the page address is only its SHA-256
 * (`tokenHash`). `entryId` is null when the address has no entry (or is not pending or confirmed): those rows work
 * the same while the page is open. They and unanswered rows are pruned after a day, with the sign-up attempts.
 */
export const waitlistSurveys = pgTable(
  "waitlist_surveys",
  {
    id: id(),
    entryId: uuid().references(() => waitlistEntries.id, { onDelete: "cascade" }),
    /** SHA-256 of the page token (32 random bytes, base64url). The token itself is only in the redirect. */
    tokenHash: text().notNull().unique(),
    /** The sign-up's locale: the question pages use it. */
    locale: text().notNull(),
    foundVia: text(),
    foundViaOther: text(),
    goal: text(),
    createdAt: createdAt(),
    answeredAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.entryId, t.createdAt), index().on(t.createdAt)],
);
