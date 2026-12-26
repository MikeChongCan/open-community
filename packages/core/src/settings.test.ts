import { afterAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { createDb, schema } from "@terminus/db";
import { decryptSetting, encryptSetting, maskSecret, settingsEncryptionKey, SettingsStore } from "./settings";

test("secrets are encrypted with AES-256-GCM, bound to their key", () => {
  const key = randomBytes(32);
  const stored = encryptSetting(key, "payments.stripeSecretKey", "sk_test_abc");
  expect(stored).toMatch(/^v1:/);
  expect(stored).not.toContain("sk_test_abc");
  expect(decryptSetting(key, "payments.stripeSecretKey", stored)).toBe("sk_test_abc");
  // Another setting's name, another key or a tampered ciphertext all fail.
  expect(() => decryptSetting(key, "email.resendApiKey", stored)).toThrow();
  expect(() => decryptSetting(randomBytes(32), "payments.stripeSecretKey", stored)).toThrow();
  const [v, iv, tag, ct] = stored.split(":");
  const flipped = Buffer.from(ct!, "base64url");
  flipped[0]! ^= 1;
  expect(() => decryptSetting(key, "payments.stripeSecretKey", [v, iv, tag, flipped.toString("base64url")].join(":"))).toThrow();
  // Two encryptions of the same value differ (random IV).
  expect(encryptSetting(key, "x", "same")).not.toBe(encryptSetting(key, "x", "same"));
});

test("SETTINGS_ENCRYPTION_KEY accepts hex or base64 of 32 bytes; production needs it", () => {
  const raw = randomBytes(32);
  expect(settingsEncryptionKey({ SETTINGS_ENCRYPTION_KEY: raw.toString("hex") })!.equals(raw)).toBe(true);
  expect(settingsEncryptionKey({ SETTINGS_ENCRYPTION_KEY: raw.toString("base64") })!.equals(raw)).toBe(true);
  expect(settingsEncryptionKey({ SETTINGS_ENCRYPTION_KEY: raw.toString("base64url") })!.equals(raw)).toBe(true);
  expect(() => settingsEncryptionKey({ SETTINGS_ENCRYPTION_KEY: "too-short" })).toThrow();
  expect(settingsEncryptionKey({ NODE_ENV: "production" })).toBeNull();
  expect(settingsEncryptionKey({})!.length).toBe(32);
});

test("masking never shows short secrets", () => {
  expect(maskSecret("short")).toBe("••••");
  expect(maskSecret("re_1234567890abcdef")).toBe("••••cdef");
});

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const KEYS = ["brand.name", "brand.supportEmail", "email.resendApiKey", "email.provider"];
afterAll(async () => {
  await db.delete(schema.instanceSettings).where(inArray(schema.instanceSettings.key, KEYS));
});

test("environment > database > default, with sources, read-only env values, audit without values", async () => {
  const env: Record<string, string | undefined> = { NODE_ENV: "test", SETTINGS_ENCRYPTION_KEY: randomBytes(32).toString("hex") };
  const store = new SettingsStore(db, { env, ttlMs: 0 });
  await store.set({ "brand.name": null, "email.resendApiKey": null, "email.provider": null }, { actorId: null, via: "script" });

  expect(await store.resolve("email.provider")).toEqual({ value: "log", source: "default" });
  expect(await store.resolve("brand.name")).toEqual({ value: undefined, source: "unset" });

  const secret = `re_${randomBytes(12).toString("hex")}`;
  await store.set({ "brand.name": "Acme Academy", "email.resendApiKey": secret, "email.provider": "resend" }, { actorId: null, via: "script" });
  expect(await store.resolve("brand.name")).toEqual({ value: "Acme Academy", source: "db" });
  expect(await store.get("email.resendApiKey")).toBe(secret);
  const [row] = await db.select().from(schema.instanceSettings).where(eq(schema.instanceSettings.key, "email.resendApiKey"));
  expect(row!.encrypted).toBe(true);
  expect(row!.value).not.toContain(secret);

  const described = await store.describe("email");
  const keyItem = described.find((i) => i.key === "email.resendApiKey")!;
  expect(keyItem).toMatchObject({ source: "db", readOnly: false, isSet: true, value: `••••${secret.slice(-4)}` });
  expect(JSON.stringify(described)).not.toContain(secret);

  // The environment wins and locks the setting.
  env.BRAND_NAME = "From Env";
  expect(await store.resolve("brand.name")).toEqual({ value: "From Env", source: "env" });
  expect((await store.describe("brand")).find((i) => i.key === "brand.name")).toMatchObject({ readOnly: true, source: "env", value: "From Env" });
  await expect(store.set({ "brand.name": "x" }, { actorId: null, via: "script" })).rejects.toThrow(/environment variable BRAND_NAME/);
  delete env.BRAND_NAME;

  // Validation.
  await expect(store.set({ "email.provider": "carrier-pigeon" }, { actorId: null, via: "script" })).rejects.toThrow(/must be one of/);
  await expect(store.set({ "brand.supportEmail": "nope" }, { actorId: null, via: "script" })).rejects.toThrow(/email address/);

  // Clearing falls back to the default.
  await store.set({ "email.provider": null }, { actorId: null, via: "script" });
  expect(await store.resolve("email.provider")).toEqual({ value: "log", source: "default" });

  const audits = await db.select().from(schema.instanceSettingsAudit).where(inArray(schema.instanceSettingsAudit.key, KEYS));
  expect(audits.some((a) => a.key === "email.resendApiKey" && a.action === "set" && a.via === "script")).toBe(true);
  expect(JSON.stringify(audits)).not.toContain(secret);

  // A wrong encryption key reads the secret as unset instead of failing.
  const other = new SettingsStore(db, { env: { SETTINGS_ENCRYPTION_KEY: randomBytes(32).toString("hex") }, ttlMs: 0 });
  expect(await other.get("email.resendApiKey")).toBeUndefined();
});

test("production without SETTINGS_ENCRYPTION_KEY refuses to store secrets but stores plain settings", async () => {
  const store = new SettingsStore(db, { env: { NODE_ENV: "production" }, ttlMs: 0 });
  await expect(store.set({ "email.resendApiKey": "re_x" }, { actorId: null, via: "script" })).rejects.toThrow(/SETTINGS_ENCRYPTION_KEY/);
  await store.set({ "brand.name": "Plain" }, { actorId: null, via: "script" });
  expect(await store.get("brand.name")).toBe("Plain");
});

test("the cache picks up changes from other processes after its TTL", async () => {
  const a = new SettingsStore(db, { env: {}, ttlMs: 60_000 });
  const b = new SettingsStore(db, { env: {}, ttlMs: 0 });
  await b.set({ "brand.supportEmail": "one@example.com" }, { actorId: null, via: "script" });
  expect(await a.get("brand.supportEmail")).toBe("one@example.com");
  await b.set({ "brand.supportEmail": "two@example.com" }, { actorId: null, via: "script" });
  expect(await a.get("brand.supportEmail")).toBe("one@example.com");
  (a as unknown as { cache: { at: number } }).cache.at -= 60_000; // the TTL passes
  expect(await a.get("brand.supportEmail")).toBe("two@example.com");
});
