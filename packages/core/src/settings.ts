import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { desc, eq, inArray } from "drizzle-orm";
import type { MessageDescriptor } from "@lingui/core";
import { schema, type Db } from "@terminus/db";
import type { Locale } from "@terminus/i18n";
import { translate } from "@terminus/i18n/server";
import { viewerLanguage } from "./email-language";
import { DomainError, type Ctx } from "./context";
import { defaultCommunity } from "./communities";
import { assertAdmin } from "./permissions";
import { validateApplePrivateKey } from "./social-sign-in";

/**
 * Settings center: runtime configuration of this instance (email, file storage, payments, brand, live rooms, sign-in, the public site) that admins change in
 * the app or over MCP, without a restart.
 *
 * Every setting has an environment variable. Precedence: environment variable > database row (`instance_settings`) >
 * default. A setting set by the environment is read-only here, and reads report where each value came from. Secrets are
 * encrypted at rest with AES-256-GCM (SETTINGS_ENCRYPTION_KEY) and reads only ever return them masked.
 *
 * Other code reads values with `getSetting(db, "payments.stripeSecretKey")` (or `settingsFor(db)` for several); each
 * process caches the rows for a few seconds, so a change made in the API reaches the worker within that time.
 */

export type SettingSection = "email" | "storage" | "payments" | "brand" | "live" | "auth" | "site";
export type SettingKind = "string" | "secret" | "enum" | "boolean" | "url" | "email" | "integer";
export type SettingSource = "env" | "db" | "default" | "unset";

export type SettingDef = {
  key: string;
  section: SettingSection;
  /** The environment variable that overrides it (secrets may also come from `<ENV>_FILE`). */
  env: string;
  kind: SettingKind;
  /** Admin-facing name and help text: English message descriptors, translated for the viewer in `describe`. */
  label: MessageDescriptor;
  description?: MessageDescriptor;
  options?: readonly string[];
  default?: string;
  /** `url` settings: accepted schemes (default http and https). */
  protocols?: readonly string[];
  /** `integer` settings: inclusive bounds. */
  min?: number;
  max?: number;
};

export const SETTINGS = [
  // Email (issue #42)
  { key: "email.provider", section: "email", env: "EMAIL_PROVIDER", kind: "enum", options: ["log", "resend", "ses", "smtp"], default: "log", label: /* i18n */ { id: "Provider" }, description: /* i18n */ { id: "log prints mail to the server log (development)" } },
  { key: "email.from", section: "email", env: "EMAIL_FROM", kind: "string", label: /* i18n */ { id: "Sender" }, description: /* i18n */ { id: 'e.g. "Community <noreply@example.com>", on a domain verified with the provider' } },
  { key: "email.resendApiKey", section: "email", env: "RESEND_API_KEY", kind: "secret", label: /* i18n */ { id: "Resend API key" } },
  { key: "email.resendWebhookSecret", section: "email", env: "RESEND_WEBHOOK_SECRET", kind: "secret", label: /* i18n */ { id: "Resend webhook signing secret" }, description: /* i18n */ { id: "whsec_…, for bounce and complaint webhooks" } },
  { key: "email.sesRegion", section: "email", env: "SES_REGION", kind: "string", default: "us-east-1", label: /* i18n */ { id: "SES region" } },
  { key: "email.sesAccessKeyId", section: "email", env: "SES_ACCESS_KEY_ID", kind: "string", label: /* i18n */ { id: "SES access key ID" } },
  { key: "email.sesSecretAccessKey", section: "email", env: "SES_SECRET_ACCESS_KEY", kind: "secret", label: /* i18n */ { id: "SES secret access key" } },
  { key: "email.sesConfigurationSet", section: "email", env: "SES_CONFIGURATION_SET", kind: "string", label: /* i18n */ { id: "SES configuration set" }, description: /* i18n */ { id: "Optional; needed for bounce and complaint events via SNS" } },
  { key: "email.snsTopicArn", section: "email", env: "SES_SNS_TOPIC_ARN", kind: "string", label: /* i18n */ { id: "SNS topic ARN" }, description: /* i18n */ { id: "Required for the SES bounce webhook: only notifications from this topic are accepted" } },
  { key: "email.smtpUrl", section: "email", env: "SMTP_URL", kind: "secret", label: /* i18n */ { id: "SMTP URL" }, description: /* i18n */ { id: "smtps://user:pass@smtp.example.com:465" } },
  // File storage (issue #41)
  { key: "storage.driver", section: "storage", env: "STORAGE", kind: "enum", options: ["local", "s3"], label: /* i18n */ { id: "Storage" }, description: /* i18n */ { id: "Default: s3 when a bucket is set, else local disk" } },
  { key: "storage.s3Endpoint", section: "storage", env: "S3_ENDPOINT", kind: "url", label: /* i18n */ { id: "S3 endpoint" }, description: /* i18n */ { id: "e.g. http://rustfs:9000, https://<account>.r2.cloudflarestorage.com" } },
  { key: "storage.s3Region", section: "storage", env: "S3_REGION", kind: "string", default: "us-east-1", label: /* i18n */ { id: "Region" } },
  { key: "storage.s3Bucket", section: "storage", env: "S3_BUCKET", kind: "string", label: /* i18n */ { id: "Bucket" } },
  { key: "storage.s3AccessKeyId", section: "storage", env: "S3_ACCESS_KEY_ID", kind: "string", label: /* i18n */ { id: "Access key ID" } },
  { key: "storage.s3SecretAccessKey", section: "storage", env: "S3_SECRET_ACCESS_KEY", kind: "secret", label: /* i18n */ { id: "Secret access key" } },
  { key: "storage.s3ForcePathStyle", section: "storage", env: "S3_FORCE_PATH_STYLE", kind: "boolean", default: "true", label: /* i18n */ { id: "Path-style addressing" }, description: /* i18n */ { id: "On for RustFS, SeaweedFS, MinIO; off for virtual-hosted buckets (AWS S3)" } },
  { key: "storage.s3PublicUrl", section: "storage", env: "S3_PUBLIC_URL", kind: "url", label: /* i18n */ { id: "Public base URL" }, description: /* i18n */ { id: "Optional CDN or reverse proxy for public files" } },
  // Payments (issue #34; read by commerce modules)
  { key: "payments.stripeSecretKey", section: "payments", env: "STRIPE_SECRET_KEY", kind: "secret", label: /* i18n */ { id: "Stripe secret key" }, description: /* i18n */ { id: "A restricted key (rk_…) or secret key (sk_…)" } },
  { key: "payments.stripeWebhookSecret", section: "payments", env: "STRIPE_WEBHOOK_SECRET", kind: "secret", label: /* i18n */ { id: "Stripe webhook signing secret" } },
  { key: "payments.stripePublishableKey", section: "payments", env: "STRIPE_PUBLISHABLE_KEY", kind: "string", label: /* i18n */ { id: "Stripe publishable key" } },
  // Brand (read by the brand configuration)
  { key: "brand.name", section: "brand", env: "BRAND_NAME", kind: "string", label: /* i18n */ { id: "Brand name" } },
  { key: "brand.supportEmail", section: "brand", env: "BRAND_SUPPORT_EMAIL", kind: "email", label: /* i18n */ { id: "Support email" } },
  { key: "brand.logoUrl", section: "brand", env: "BRAND_LOGO_URL", kind: "url", label: /* i18n */ { id: "Logo URL" } },
  // Live rooms on a LiveKit server (issue #27; read by the live-livekit module). Unset: the built-in peer-to-peer rooms.
  { key: "live.livekitUrl", section: "live", env: "LIVEKIT_URL", kind: "url", protocols: ["wss:", "ws:", "https:", "http:"], label: /* i18n */ { id: "LiveKit server URL" }, description: /* i18n */ { id: "wss://<project>.livekit.cloud or your own server. Empty: live rooms stay peer-to-peer (up to 6 people)" } },
  { key: "live.livekitPublicUrl", section: "live", env: "LIVEKIT_PUBLIC_URL", kind: "url", protocols: ["wss:", "ws:", "https:", "http:"], label: /* i18n */ { id: "Public URL for the apps" }, description: /* i18n */ { id: "Optional, when browsers and phones reach the server at another address than the API does (e.g. wss://live.example.com while the API uses http://livekit:7880)" } },
  { key: "live.livekitApiKey", section: "live", env: "LIVEKIT_API_KEY", kind: "string", label: /* i18n */ { id: "API key" } },
  { key: "live.livekitApiSecret", section: "live", env: "LIVEKIT_API_SECRET", kind: "secret", label: /* i18n */ { id: "API secret" }, description: /* i18n */ { id: "Signs room tokens and verifies LiveKit's webhooks" } },
  { key: "live.maxParticipants", section: "live", env: "LIVEKIT_MAX_PARTICIPANTS", kind: "integer", min: 2, max: 10000, default: "100", label: /* i18n */ { id: "People per room" } },
  { key: "live.maxGuests", section: "live", env: "LIVEKIT_MAX_GUESTS", kind: "integer", min: 1, max: 50, default: "3", label: /* i18n */ { id: "Guests on stage" }, description: /* i18n */ { id: "How many people the host can invite to speak at once, besides the host" } },
  // Sign in with Google / Apple (read by @terminus/auth): a provider's button appears once its credentials are complete.
  { key: "auth.googleClientId", section: "auth", env: "GOOGLE_CLIENT_ID", kind: "string", label: /* i18n */ { id: "Google client ID" }, description: /* i18n */ { id: "OAuth client (Web application) in Google Cloud, redirect URI <API>/api/auth/callback/google" } },
  { key: "auth.googleClientSecret", section: "auth", env: "GOOGLE_CLIENT_SECRET", kind: "secret", label: /* i18n */ { id: "Google client secret" } },
  { key: "auth.appleClientId", section: "auth", env: "APPLE_CLIENT_ID", kind: "string", label: /* i18n */ { id: "Apple Services ID" }, description: /* i18n */ { id: "For the web: a Services ID with return URL <API>/api/auth/callback/apple" } },
  { key: "auth.appleTeamId", section: "auth", env: "APPLE_TEAM_ID", kind: "string", label: /* i18n */ { id: "Apple team ID" } },
  { key: "auth.appleKeyId", section: "auth", env: "APPLE_KEY_ID", kind: "string", label: /* i18n */ { id: "Apple key ID" }, description: /* i18n */ { id: "A Sign in with Apple key: the client secret is signed with it and renewed automatically" } },
  { key: "auth.applePrivateKey", section: "auth", env: "APPLE_PRIVATE_KEY", kind: "secret", label: /* i18n */ { id: "Apple private key (.p8)" }, description: /* i18n */ { id: "The contents of AuthKey_<key id>.p8" } },
  { key: "auth.appleBundleId", section: "auth", env: "APPLE_APP_BUNDLE_ID", kind: "string", label: /* i18n */ { id: "iOS app bundle ID" }, description: /* i18n */ { id: "Sign in with Apple inside the iOS app (needs only this)" } },
  // The public site (read by the sign-up hook, the landing page and the waitlist).
  { key: "site.launchMode", section: "site", env: "SITE_LAUNCH_MODE", kind: "enum", options: ["open", "waitlist"], default: "open", label: /* i18n */ { id: "Launch mode" }, description: /* i18n */ { id: "open: anyone may sign up; waitlist: new accounts need a waitlist invitation (existing members are never blocked)" } },
] as const satisfies readonly SettingDef[];

export type SettingKey = (typeof SETTINGS)[number]["key"];
export const SETTING_SECTIONS: readonly SettingSection[] = ["email", "storage", "payments", "brand", "live", "auth", "site"];

const DEFS = new Map<string, SettingDef>(SETTINGS.map((d) => [d.key, d]));
export const settingDef = (key: string) => DEFS.get(key);
export const sectionDefs = (section: SettingSection): SettingDef[] => SETTINGS.filter((d) => d.section === section);

type Env = Record<string, string | undefined>;

/** `NAME`, or the contents of the file named by `NAME_FILE` (Docker/Yoho secrets), from `env`. */
export function envValue(env: Env, name: string): string | undefined {
  const value = env[name];
  if (value) return value;
  const file = env[`${name}_FILE`];
  if (!file) return undefined;
  try {
    return readFileSync(file, "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

// --- Encryption ----------------------------------------------------------------------------------

const DEV_KEY = createHash("sha256").update("terminus-dev-settings-key-not-for-production").digest();

/**
 * The 32-byte key from SETTINGS_ENCRYPTION_KEY: 64 hex characters, base64 of 32 bytes, or any longer random string (hashed); `openssl rand -hex 32`.
 * Without it, development uses a fixed key; production cannot store secrets (null).
 */
export function settingsEncryptionKey(env: Env = process.env): Buffer | null {
  const raw = envValue(env, "SETTINGS_ENCRYPTION_KEY")?.trim();
  if (!raw) {
    if (env.NODE_ENV === "production") return null;
    // Development: derived from the auth secret when there is one (so a deploy that forgot NODE_ENV does not use a
    // public key), else a fixed development key.
    const authSecret = envValue(env, "BETTER_AUTH_SECRET");
    return authSecret ? createHash("sha256").update(`terminus-settings:${authSecret}`).digest() : DEV_KEY;
  }
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, "hex");
  const b = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (b.length === 32 && /^[A-Za-z0-9+/_-]{43}=?$/.test(raw)) return b;
  // Any other long random string (e.g. a generated secret of another shape) is hashed to 32 bytes.
  if (raw.length >= 32) return createHash("sha256").update(raw).digest();
  throw new Error("SETTINGS_ENCRYPTION_KEY must be at least 32 characters: 64 hex characters, base64 of 32 bytes, or a longer random string (openssl rand -hex 32)");
}

/** AES-256-GCM with a random IV; the setting's key is the additional authenticated data, so a value cannot be moved to another key. */
export function encryptSetting(key: Buffer, name: string, plaintext: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(name));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return `v1:${iv.toString("base64url")}:${cipher.getAuthTag().toString("base64url")}:${ct.toString("base64url")}`;
}

export function decryptSetting(key: Buffer, name: string, stored: string) {
  const [v, iv, tag, ct] = stored.split(":");
  if (v !== "v1" || !iv || !tag || ct === undefined) throw new Error("Unknown encrypted setting format");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(name));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}

/** What reads show of a secret: never the value; its last 4 characters when it is long enough not to give it away. */
export const maskSecret = (value: string) => (value.length >= 16 ? `••••${value.slice(-4)}` : "••••");

// --- Store ---------------------------------------------------------------------------------------

type Row = { value: string; encrypted: boolean; updatedAt: Date; updatedBy: string | null };
export type ResolvedSetting = { value: string | undefined; source: SettingSource };
export type SettingsWriter = { actorId: string | null; via: "app" | "mcp" | "api_key" | "script"; clientId?: string };

const CACHE_MS = 5_000;

export class SettingsStore {
  private cache: { at: number; rows: Promise<Map<string, Row>> } | null = null;
  private readonly env: Env;
  private readonly ttl: number;
  private listeners = new Set<() => void>();

  constructor(
    private readonly db: Db,
    opts: { env?: Env; ttlMs?: number } = {},
  ) {
    this.env = opts.env ?? process.env;
    this.ttl = opts.ttlMs ?? CACHE_MS;
  }

  /** Forget the cached rows (the next read loads them again). */
  invalidate() {
    this.cache = null;
    for (const l of this.listeners) l();
  }

  /** Called after this process changes a setting (other processes notice within the cache time). */
  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private rows() {
    if (this.cache && Date.now() - this.cache.at < this.ttl) return this.cache.rows;
    const rows = this.db
      .select()
      .from(schema.instanceSettings)
      .then((list) => new Map(list.map((r) => [r.key, { value: r.value, encrypted: r.encrypted, updatedAt: r.updatedAt, updatedBy: r.updatedBy }])))
      .catch((error) => {
        // A missing table (migrations not run yet) or a lost connection: environment and defaults still apply.
        this.cache = null;
        console.error("[settings] could not load instance settings", error instanceof Error ? error.message : error);
        return new Map<string, Row>();
      });
    this.cache = { at: Date.now(), rows };
    return rows;
  }

  private decode(key: string, row: Row): string | undefined {
    if (!row.encrypted) return row.value;
    const k = settingsEncryptionKey(this.env);
    if (!k) {
      console.error(`[settings] ${key} is encrypted but SETTINGS_ENCRYPTION_KEY is not set`);
      return undefined;
    }
    try {
      return decryptSetting(k, key, row.value);
    } catch {
      console.error(`[settings] ${key} could not be decrypted (wrong SETTINGS_ENCRYPTION_KEY?)`);
      return undefined;
    }
  }

  /** A setting's value and where it came from: environment > database > default. */
  async resolve(key: SettingKey | string): Promise<ResolvedSetting> {
    const def = DEFS.get(key);
    if (!def) throw new Error(`Unknown setting ${key}`);
    const fromEnv = envValue(this.env, def.env);
    if (fromEnv !== undefined && fromEnv !== "") return { value: fromEnv, source: "env" };
    const row = (await this.rows()).get(key);
    const fromDb = row ? this.decode(key, row) : undefined;
    if (fromDb !== undefined && fromDb !== "") return { value: fromDb, source: "db" };
    if (def.default !== undefined) return { value: def.default, source: "default" };
    return { value: undefined, source: "unset" };
  }

  async get(key: SettingKey | string) {
    return (await this.resolve(key)).value;
  }

  /** Every value of a section, resolved. */
  async values(section: SettingSection): Promise<Record<string, string | undefined>> {
    const out: Record<string, string | undefined> = {};
    for (const def of sectionDefs(section)) out[def.key] = await this.get(def.key);
    return out;
  }

  /** Public base URL of the API (where Better Auth's `/api/auth/callback/<id>` lives). */
  authCallbackBase(fallback?: string) {
    const raw = envValue(this.env, "BETTER_AUTH_URL")?.trim() || fallback?.trim() || `http://localhost:${this.env.PORT ?? 3000}`;
    return raw.replace(/\/+$/, "");
  }

  /** A short fingerprint of a section's resolved values: transports and storage are rebuilt when it changes. */
  async fingerprint(section: SettingSection) {
    return createHash("sha256").update(JSON.stringify(await this.values(section))).digest("base64url").slice(0, 16);
  }

  /** The section as admins see it: every setting with its masked value, its source, and whether the environment locks it. */
  async describe(section: SettingSection, locale: Locale = "en") {
    const rows = await this.rows();
    const items = [];
    for (const def of sectionDefs(section)) {
      const { value, source } = await this.resolve(def.key);
      const row = rows.get(def.key);
      items.push({
        key: def.key,
        label: translate(locale, def.label),
        description: def.description ? translate(locale, def.description) : null,
        kind: def.kind,
        options: def.options ? [...def.options] : null,
        env: def.env,
        value: value === undefined ? null : def.kind === "secret" ? maskSecret(value) : value,
        isSet: value !== undefined && source !== "default",
        source,
        readOnly: source === "env",
        updatedAt: source === "db" && row ? row.updatedAt.toISOString() : null,
      });
    }
    return items;
  }

  /**
   * Changes settings (null or "" clears the database value). Settings set by the environment cannot be changed here.
   * Secrets are encrypted; every change is written to the audit table (without its value).
   */
  async set(changes: Record<string, string | null | undefined>, who: SettingsWriter) {
    const entries = Object.entries(changes).filter(([, v]) => v !== undefined) as [string, string | null][];
    for (const [key, value] of entries) {
      const def = DEFS.get(key);
      if (!def) throw new DomainError("BAD_REQUEST", `Unknown setting ${key}`);
      const fromEnv = envValue(this.env, def.env);
      if (fromEnv !== undefined && fromEnv !== "") throw new DomainError("CONFLICT", `${key} is set by the environment variable ${def.env} and cannot be changed here`);
      if (value !== null && value !== "") validateSetting(def, value);
    }
    if (!entries.length) return;
    const encKey = entries.some(([key, v]) => DEFS.get(key)!.kind === "secret" && v) ? settingsEncryptionKey(this.env) : null;
    if (entries.some(([key, v]) => DEFS.get(key)!.kind === "secret" && v) && !encKey) {
      throw new DomainError("BAD_REQUEST", "Set SETTINGS_ENCRYPTION_KEY on the server to store secrets in the database");
    }
    await this.db.transaction(async (tx) => {
      const t = schema.instanceSettings;
      const clear = entries.filter(([, v]) => v === null || v === "").map(([k]) => k);
      if (clear.length) await tx.delete(t).where(inArray(t.key, clear));
      for (const [key, value] of entries) {
        if (value === null || value === "") continue;
        const secret = DEFS.get(key)!.kind === "secret";
        const stored = secret ? encryptSetting(encKey!, key, value) : value.trim();
        await tx
          .insert(t)
          .values({ key, value: stored, encrypted: secret, updatedAt: new Date(), updatedBy: who.actorId })
          .onConflictDoUpdate({ target: t.key, set: { value: stored, encrypted: secret, updatedAt: new Date(), updatedBy: who.actorId } });
      }
      await tx.insert(schema.instanceSettingsAudit).values(
        entries.map(([key, value]) => ({ key, action: value === null || value === "" ? "clear" : "set", actorId: who.actorId, via: who.via, clientId: who.clientId ?? null })),
      );
    });
    this.invalidate();
  }
}

function validateSetting(def: SettingDef, value: string) {
  const bad = (why: string) => new DomainError("BAD_REQUEST", `${def.key}: ${why}`);
  if (value.length > 4096) throw bad("too long");
  if (def.kind === "enum" && !def.options!.includes(value)) throw bad(`must be one of ${def.options!.join(", ")}`);
  if (def.kind === "boolean" && !["true", "false"].includes(value)) throw bad("must be true or false");
  if (def.kind === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw bad("must be an email address");
  if (def.kind === "integer") {
    const n = Number(value);
    if (!/^\d+$/.test(value) || (def.min !== undefined && n < def.min) || (def.max !== undefined && n > def.max)) throw bad(`must be a whole number from ${def.min ?? 0} to ${def.max ?? "any"}`);
  }
  if (def.kind === "url") {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw bad("must be a URL");
    }
    const protocols = def.protocols ?? ["http:", "https:"];
    if (!protocols.includes(url.protocol)) throw bad(`must be a ${protocols.map((p) => p.slice(0, -1)).join(", ")} URL`);
  }
  if (def.key === "auth.applePrivateKey") {
    try {
      validateApplePrivateKey(value);
    } catch {
      throw bad("must be a valid Sign in with Apple private key (.p8)");
    }
  }
}

const stores = new WeakMap<Db, SettingsStore>();

/** This process's settings store for a database (one cache per connection pool). */
export function settingsFor(db: Db): SettingsStore {
  let store = stores.get(db);
  if (!store) stores.set(db, (store = new SettingsStore(db)));
  return store;
}

/**
 * One setting's effective value (environment > database > default), e.g.
 * `await getSetting(db, "payments.stripeSecretKey")`. Undefined when it is not configured.
 */
export const getSetting = (db: Db, key: SettingKey) => settingsFor(db).get(key);

/** `getSetting` plus where the value came from (`env`, `db`, `default` or `unset`). */
export const resolveSetting = (db: Db, key: SettingKey) => settingsFor(db).resolve(key);

// --- Admin procedures ----------------------------------------------------------------------------

/**
 * Instance settings belong to the deployment's community (COMMUNITY_SLUG, else the oldest): only its human admins (or
 * agents with an explicit `settings.*` key) may read or change them, never admins of other communities on the instance.
 */
async function assertInstanceAdmin(ctx: Ctx, action: string) {
  assertAdmin(ctx, action);
  const home = await defaultCommunity(ctx.db, ctx.communitySlug ?? process.env.COMMUNITY_SLUG);
  if (home.id !== ctx.viewer.communityId) throw new DomainError("FORBIDDEN", "Instance settings are managed by the admins of the main community", "ADMINS_ONLY");
}

export const settingsStoreOf = (ctx: Ctx) => ctx.settings ?? settingsFor(ctx.db);

export async function getSettingsSection(ctx: Ctx, section: SettingSection) {
  await assertInstanceAdmin(ctx, "settings.read");
  return { section, items: await settingsStoreOf(ctx).describe(section, await viewerLanguage(ctx)) };
}

/** Writes a section's settings: a key with null (or "") clears it; keys left out are unchanged. */
export async function setSettingsSection(ctx: Ctx, section: SettingSection, values: Record<string, string | null | undefined>) {
  await assertInstanceAdmin(ctx, "settings.write");
  for (const key of Object.keys(values)) {
    if (settingDef(key)?.section !== section) throw new DomainError("BAD_REQUEST", `${key} is not a ${section} setting`);
  }
  await settingsStoreOf(ctx).set(values, writerOf(ctx));
  return getSettingsSection(ctx, section);
}

/** Auth settings section plus the API's public callback base URL (`BETTER_AUTH_URL`). */
export async function getAuthSettingsSection(ctx: Ctx) {
  const base = await getSettingsSection(ctx, "auth");
  return { ...base, callbackBase: settingsStoreOf(ctx).authCallbackBase(ctx.files?.baseUrl) };
}

export async function setAuthSettingsSection(ctx: Ctx, values: Record<string, string | null | undefined>) {
  const base = await setSettingsSection(ctx, "auth", values);
  return { ...base, callbackBase: settingsStoreOf(ctx).authCallbackBase(ctx.files?.baseUrl) };
}

export const writerOf = (ctx: Ctx): SettingsWriter => ({
  actorId: ctx.viewer.id,
  via: ctx.via === "mcp" ? "mcp" : ctx.via === "cli" ? "script" : ctx.viewer.scopes ? "api_key" : "app",
  clientId: ctx.oauthClientId,
});

/** Assertion for setting tests (they may send mail or touch storage). */
export const assertSettingsAdmin = (ctx: Ctx, action = "settings.write") => assertInstanceAdmin(ctx, action);

/** Recent setting changes: who changed which key, when and through what (never values). */
export async function listSettingsAudit(ctx: Ctx, input: { limit?: number } = {}) {
  await assertInstanceAdmin(ctx, "settings.read");
  const a = schema.instanceSettingsAudit;
  const rows = await ctx.db
    .select({ id: a.id, key: a.key, action: a.action, via: a.via, clientId: a.clientId, createdAt: a.createdAt, actorId: a.actorId, actorName: schema.actors.displayName })
    .from(a)
    .leftJoin(schema.actors, eq(schema.actors.id, a.actorId))
    .orderBy(desc(a.createdAt))
    .limit(Math.min(Math.max(input.limit ?? 50, 1), 200));
  return { items: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) };
}
