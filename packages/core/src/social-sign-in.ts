import { createHash, createPrivateKey, sign } from "node:crypto";
import type { SettingsStore } from "./settings";

/**
 * Sign in with Google and Apple: the credentials come from the settings center (`auth.*`; environment variables win),
 * so admins turn a provider on or off without a restart. A provider counts as configured only when everything it needs
 * is set; the sign-in pages show its button then (`signInProviders`, served at `/api/public/sign-in-providers`).
 *
 * Who may claim what is decided by @terminus/auth like any other sign-up: a provider account whose email the provider
 * reports as verified may claim a pre-created (invited or imported) member with that email; an unverified one may not.
 */

export type GoogleCredentials = { clientId: string; clientSecret: string };
/**
 * `clientId` and `clientSecret` (a JWT signed with the .p8 key) are the web flow (a Services ID); `bundleId` is the iOS
 * app, which signs in natively and sends Apple's ID token, checked against it. Either half may be missing.
 */
export type AppleCredentials = { clientId: string | null; clientSecret: string | null; bundleId: string | null };
export type SocialSignInConfig = { google: GoogleCredentials | null; apple: AppleCredentials | null };

type Store = Pick<SettingsStore, "get">;

const trimmed = async (store: Store, key: string) => (await store.get(key))?.trim() || null;

export async function socialSignInConfig(store: Store, now = new Date()): Promise<SocialSignInConfig> {
  const [googleClientId, googleClientSecret, appleClientId, teamId, keyId, privateKey, bundleId] = await Promise.all(
    ["auth.googleClientId", "auth.googleClientSecret", "auth.appleClientId", "auth.appleTeamId", "auth.appleKeyId", "auth.applePrivateKey", "auth.appleBundleId"].map((k) => trimmed(store, k)),
  );
  const google = googleClientId && googleClientSecret ? { clientId: googleClientId, clientSecret: googleClientSecret } : null;
  let clientSecret: string | null = null;
  if (appleClientId && teamId && keyId && privateKey) {
    const keyFingerprint = createHash("sha256").update(JSON.stringify({ teamId, keyId, privateKey })).digest("base64url");
    if (failedAppleKey !== keyFingerprint) {
      try {
        clientSecret = appleClientSecret({ clientId: appleClientId, teamId, keyId, privateKey }, now);
        failedAppleKey = null;
      } catch (error) {
        failedAppleKey = keyFingerprint;
        console.error("[auth] Apple private key could not be used:", error instanceof Error ? error.message : error);
      }
    }
  }
  const web = clientSecret ? { clientId: appleClientId!, clientSecret } : { clientId: null, clientSecret: null };
  const apple = web.clientSecret || bundleId ? { ...web, bundleId: bundleId ?? null } : null;
  return { google, apple };
}

/** Which sign-in buttons to show: Google, Apple on the web (and Android), Apple inside the iOS app. */
export async function signInProviders(store: Store) {
  const { google, apple } = await socialSignInConfig(store);
  return { google: !!google, apple: !!apple?.clientSecret, appleNative: !!apple?.bundleId };
}

/**
 * The text of a .p8 key as PEM, however it was pasted: with newlines, with literal `\n`, or flattened onto one line
 * by a single-line field.
 */
export function normalizePem(raw: string) {
  const text = raw.replace(/\\n/g, "\n").trim();
  const match = text.match(/-----BEGIN ([A-Z ]+)-----([\s\S]*?)-----END \1-----/);
  const label = match?.[1] ?? "PRIVATE KEY";
  const body = (match ? match[2]! : text).replace(/\s+/g, "");
  return `-----BEGIN ${label}-----\n${body.match(/.{1,64}/g)?.join("\n") ?? ""}\n-----END ${label}-----\n`;
}

/** Checks that an Apple .p8 private key parses as a P-256 EC key usable for ES256 client secrets. */
export function validateApplePrivateKey(raw: string) {
  const key = createPrivateKey(normalizePem(raw));
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new Error("Expected a P-256 EC private key (.p8)");
  }
  return key;
}

const DAY_MS = 24 * 60 * 60_000;
let minted: { input: string; at: number; token: string } | null = null;
let failedAppleKey: string | null = null;

/**
 * Apple's OAuth client secret: an ES256 JWT signed with the Sign in with Apple key (at most six months valid). One is
 * minted for 30 days and replaced daily, so nobody has to renew it by hand.
 */
export function appleClientSecret(input: { clientId: string; teamId: string; keyId: string; privateKey: string }, now = new Date()) {
  const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("base64url");
  if (minted && minted.input === fingerprint && now.getTime() - minted.at < DAY_MS && now.getTime() >= minted.at) return minted.token;
  const key = validateApplePrivateKey(input.privateKey);
  const iat = Math.floor(now.getTime() / 1000);
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${part({ alg: "ES256", kid: input.keyId, typ: "JWT" })}.${part({ iss: input.teamId, iat, exp: iat + 30 * 86_400, aud: "https://appleid.apple.com", sub: input.clientId })}`;
  const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
  const token = `${unsigned}.${signature}`;
  minted = { input: fingerprint, at: now.getTime(), token };
  return token;
}
