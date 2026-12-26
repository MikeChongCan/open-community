import { oc } from "@orpc/contract";
import { z } from "zod";
import { LaunchMode } from "./waitlist";

/**
 * Settings center (issue #43): instance configuration admins change at runtime, in the app or as MCP tools
 * (`settings_email_get`, `settings_email_set`, `settings_email_test`, …). Environment variables win and are read-only.
 */

export const SettingItem = z.object({
  key: z.string(),
  label: z.string(),
  description: z.string().nullable(),
  kind: z.enum(["string", "secret", "enum", "boolean", "url", "email", "integer"]),
  options: z.array(z.string()).nullable(),
  env: z.string().describe("The environment variable that overrides this setting"),
  value: z.string().nullable().describe("Secrets are always masked"),
  isSet: z.boolean(),
  source: z.enum(["env", "db", "default", "unset"]).describe("Where the effective value comes from: environment > database > default"),
  readOnly: z.boolean().describe("Set by the environment; change it there"),
  updatedAt: z.string().nullable(),
});
export type SettingItem = z.infer<typeof SettingItem>;

export const SettingsSectionOutput = z.object({ section: z.enum(["email", "storage", "payments", "brand", "live", "auth", "site"]), items: z.array(SettingItem) });
export type SettingsSectionOutput = z.infer<typeof SettingsSectionOutput>;

export const AuthSettingsSectionOutput = SettingsSectionOutput.extend({
  callbackBase: z.string().describe("Public API base URL where OAuth callbacks live (<callbackBase>/api/auth/callback/<provider>)"),
});
export type AuthSettingsSectionOutput = z.infer<typeof AuthSettingsSectionOutput>;

/** A value to store; null (or "") clears the database value. Keys left out stay as they are. */
const Value = z.string().max(4096).nullable().optional();

export const EmailSettingsInput = z.object({
  provider: z.enum(["log", "resend", "ses", "smtp"]).nullable().optional(),
  from: Value.describe('Sender, e.g. "Community <noreply@example.com>"'),
  resendApiKey: Value,
  resendWebhookSecret: Value,
  sesRegion: Value,
  sesAccessKeyId: Value,
  sesSecretAccessKey: Value,
  sesConfigurationSet: Value,
  snsTopicArn: Value,
  smtpUrl: Value,
});

export const StorageSettingsInput = z.object({
  driver: z.enum(["local", "s3"]).nullable().optional(),
  s3Endpoint: Value.describe("e.g. http://rustfs:9000"),
  s3Region: Value,
  s3Bucket: Value,
  s3AccessKeyId: Value,
  s3SecretAccessKey: Value,
  s3ForcePathStyle: z.enum(["true", "false"]).nullable().optional().describe("Path-style addressing (RustFS, SeaweedFS, MinIO)"),
  s3PublicUrl: Value,
});

export const PaymentsSettingsInput = z.object({
  stripeSecretKey: Value.describe("Restricted key rk_… or secret key sk_…"),
  stripeWebhookSecret: Value,
  stripePublishableKey: Value,
});

export const BrandSettingsInput = z.object({ name: Value, supportEmail: Value, logoUrl: Value });

export const LiveSettingsInput = z.object({
  livekitUrl: Value.describe("wss://<project>.livekit.cloud or your own LiveKit server; empty keeps live rooms peer-to-peer"),
  livekitPublicUrl: Value.describe("Optional address the apps use when it differs from the one the API uses"),
  livekitApiKey: Value,
  livekitApiSecret: Value,
  maxParticipants: Value.describe("People per room (2–10000, default 100)"),
  maxGuests: Value.describe("Guests on stage at once besides the host (1–50, default 3)"),
});

export const LiveTestResult = z.object({
  ok: z.boolean(),
  transport: z.enum(["mesh", "livekit"]).describe("What a room going live now would use"),
  rooms: z.number().int().nullable().describe("Rooms open on the server now"),
  lastWebhookAt: z.string().nullable().describe("Most recent webhook received from LiveKit for this community (ISO 8601), or null"),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
});

export const AuthSettingsInput = z.object({
  googleClientId: Value.describe("Google OAuth client ID (Web application); redirect URI <API>/api/auth/callback/google"),
  googleClientSecret: Value,
  appleClientId: Value.describe("Apple Services ID for the web; return URL <API>/api/auth/callback/apple"),
  appleTeamId: Value,
  appleKeyId: Value,
  applePrivateKey: Value.describe("Contents of the Sign in with Apple key AuthKey_<key id>.p8"),
  appleBundleId: Value.describe("The iOS app's bundle ID, for Sign in with Apple inside the app"),
});

export const SiteSettingsInput = z.object({
  launchMode: LaunchMode.nullable().optional().describe("open: anyone may sign up; waitlist: new accounts need a waitlist invitation"),
});

export const EmailTestResult = z.object({
  ok: z.boolean(),
  provider: z.string(),
  from: z.string().nullable(),
  messageId: z.string().nullable().describe("The provider's message id"),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
});

export const StorageTestResult = z.object({
  ok: z.boolean(),
  driver: z.enum(["s3", "local"]),
  steps: z.array(z.object({ name: z.string(), ok: z.boolean(), ms: z.number(), error: z.string().nullable() })),
  cors: z.object({ checked: z.boolean(), allowed: z.boolean().nullable(), origin: z.string().nullable(), detail: z.string() }),
});

export const PaymentsTestResult = z.object({
  ok: z.boolean(),
  mode: z.enum(["live", "test"]).nullable(),
  keyType: z.enum(["secret", "restricted"]).nullable(),
  webhookSecretSet: z.boolean(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
});

export const SettingsAuditEntry = z.object({
  id: z.string(),
  key: z.string(),
  action: z.string(),
  via: z.string(),
  clientId: z.string().nullable(),
  actorId: z.string().nullable(),
  actorName: z.string().nullable(),
  createdAt: z.string(),
});

const admin = { tags: ["admin"] as string[] };

export const settingsContract = {
  email: {
    get: oc.route({ method: "GET", path: "/settings/email", summary: "Email provider settings with each value's source (instance admins; secrets masked)", ...admin }).output(SettingsSectionOutput),
    set: oc
      .route({ method: "PUT", path: "/settings/email", summary: "Change email settings: provider (log, resend, ses, smtp), sender, keys. Applies at once (instance admins)", ...admin })
      .input(EmailSettingsInput)
      .output(SettingsSectionOutput),
    test: oc
      .route({ method: "POST", path: "/settings/email/test", summary: "Send a test email with the current settings; returns the provider's message id or why it failed (instance admins)", ...admin })
      .input(z.object({ to: z.string().email() }))
      .output(EmailTestResult),
  },
  storage: {
    get: oc.route({ method: "GET", path: "/settings/storage", summary: "File storage settings (local disk or S3-compatible: RustFS, SeaweedFS, MinIO, R2, S3) with sources (instance admins)", ...admin }).output(SettingsSectionOutput),
    set: oc
      .route({ method: "PUT", path: "/settings/storage", summary: "Change file storage settings. Applies at once; existing files are not moved (instance admins)", ...admin })
      .input(StorageSettingsInput)
      .output(SettingsSectionOutput),
    test: oc
      .route({ method: "POST", path: "/settings/storage/test", summary: "Write, read and delete a probe object with the current settings, and check CORS for browser uploads (instance admins)", ...admin })
      .output(StorageTestResult),
  },
  payments: {
    get: oc.route({ method: "GET", path: "/settings/payments", summary: "Stripe keys (masked) with sources (instance admins)", ...admin }).output(SettingsSectionOutput),
    set: oc.route({ method: "PUT", path: "/settings/payments", summary: "Change Stripe keys (instance admins)", ...admin }).input(PaymentsSettingsInput).output(SettingsSectionOutput),
    test: oc.route({ method: "POST", path: "/settings/payments/test", summary: "Check the Stripe key against Stripe's API (instance admins)", ...admin }).output(PaymentsTestResult),
  },
  brand: {
    get: oc.route({ method: "GET", path: "/settings/brand", summary: "Brand settings with sources (instance admins)", ...admin }).output(SettingsSectionOutput),
    set: oc.route({ method: "PUT", path: "/settings/brand", summary: "Change brand settings (instance admins)", ...admin }).input(BrandSettingsInput).output(SettingsSectionOutput),
  },
  live: {
    get: oc.route({ method: "GET", path: "/settings/live", summary: "Live room media server (LiveKit) settings with sources (instance admins; the secret masked)", ...admin }).output(SettingsSectionOutput),
    set: oc
      .route({ method: "PUT", path: "/settings/live", summary: "Change the LiveKit server, keys and room limits. Rooms going live from now on use it (instance admins)", ...admin })
      .input(LiveSettingsInput)
      .output(SettingsSectionOutput),
    test: oc.route({ method: "POST", path: "/settings/live/test", summary: "Check the LiveKit settings against the server (instance admins)", ...admin }).output(LiveTestResult),
  },
  auth: {
    get: oc.route({ method: "GET", path: "/settings/auth", summary: "Sign in with Google and Apple: credentials (secrets masked) with sources (instance admins)", ...admin }).output(AuthSettingsSectionOutput),
    set: oc
      .route({ method: "PUT", path: "/settings/auth", summary: "Change Google and Apple sign-in credentials; a provider's button appears once its credentials are complete (instance admins)", ...admin })
      .input(AuthSettingsInput)
      .output(AuthSettingsSectionOutput),
  },
  site: {
    get: oc.route({ method: "GET", path: "/settings/site", summary: "Public site settings (launch mode) with sources (instance admins)", ...admin }).output(SettingsSectionOutput),
    set: oc
      .route({ method: "PUT", path: "/settings/site", summary: "Change the public site settings: launch mode open or waitlist (instance admins; waitlist_setLaunchMode also emails the waitlist when opening)", ...admin })
      .input(SiteSettingsInput)
      .output(SettingsSectionOutput),
  },
  audit: oc
    .route({ method: "GET", path: "/settings/audit", summary: "Who changed which setting and when (values are never recorded) (instance admins)", ...admin })
    .input(z.object({ limit: z.coerce.number().int().min(1).max(200).optional() }))
    .output(z.object({ items: z.array(SettingsAuditEntry) })),
};

// --- Connected apps (OAuth clients connected to MCP) ----------------------------------------------

export const ConnectedApp = z.object({
  clientId: z.string(),
  name: z.string().nullable(),
  uri: z.string().nullable(),
  icon: z.string().nullable(),
  disabled: z.boolean(),
  createdAt: z.string().nullable(),
  grants: z.array(
    z.object({
      userId: z.string().nullable(),
      userName: z.string().nullable(),
      userEmail: z.string().nullable(),
      scopes: z.array(z.string()),
      connectedAt: z.string().nullable(),
      activeRefreshTokens: z.number().int(),
      lastUsedAt: z.string().nullable(),
    }),
  ),
});

export const oauthAppsContract = {
  list: oc
    .route({ method: "GET", path: "/connected-apps", summary: "OAuth apps (MCP clients) connected to this instance, who authorized them and with which scopes (instance admins)", ...admin })
    .output(z.object({ items: z.array(ConnectedApp) })),
  revoke: oc
    .route({ method: "POST", path: "/connected-apps/{clientId}/revoke", summary: "Disconnect an app: its consents and tokens stop working at once; with userId only that person's (instance admins)", ...admin })
    .input(z.object({ clientId: z.string().min(1).max(200), userId: z.string().max(100).optional(), disable: z.boolean().optional().describe("Also block the client from connecting again") }))
    .output(z.object({ revokedGrants: z.number().int(), revokedTokens: z.number().int() })),
};
