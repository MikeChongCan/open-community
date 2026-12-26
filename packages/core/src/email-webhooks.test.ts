import { afterAll, describe, expect, test } from "bun:test";
import { createHmac, createSign, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { createDb, schema, type Db } from "@terminus/db";
import { eq } from "drizzle-orm";
import { isEmailSuppressed, unsuppressEmail } from "./email";
import { handleResendWebhook, handleSesWebhook, isSnsCertUrl, snsCanonicalString, verifySvixSignature } from "./email-webhooks";
import { SettingsStore } from "./settings";

/** A settings store with no database rows: only the env object applies. */
const emptyDb = { select: () => ({ from: () => Promise.resolve([]) }) } as unknown as Db;
const storeWith = (env: Record<string, string>) => new SettingsStore(emptyDb, { env, ttlMs: 0 });

describe("svix signatures", () => {
  const secret = `whsec_${randomBytes(24).toString("base64")}`;
  const sign = (id: string, ts: number, body: string, key = secret) =>
    `v1,${createHmac("sha256", Buffer.from(key.slice(6), "base64")).update(`${id}.${ts}.${body}`).digest("base64")}`;

  test("valid, one of several, tampered, stale", () => {
    const now = Date.now();
    const ts = Math.floor(now / 1000);
    const h = (sig: string, t = ts) => new Headers({ "svix-id": "msg_1", "svix-timestamp": String(t), "svix-signature": sig });
    expect(verifySvixSignature(secret, h(sign("msg_1", ts, "{}")), "{}", now)).toBe(true);
    expect(verifySvixSignature(secret, h(`v1,AAAA ${sign("msg_1", ts, "{}")}`), "{}", now)).toBe(true);
    expect(verifySvixSignature(secret, h(sign("msg_1", ts, "{}")), '{"x":1}', now)).toBe(false);
    expect(verifySvixSignature(secret, h(sign("msg_1", ts - 600, "{}"), ts - 600), "{}", now)).toBe(false);
    expect(verifySvixSignature(secret, h(sign("msg_1", ts, "{}", `whsec_${randomBytes(24).toString("base64")}`)), "{}", now)).toBe(false);
  });
});

test("SNS canonical strings and certificate hosts", () => {
  expect(snsCanonicalString({ Type: "Notification", Message: "m", MessageId: "1", Timestamp: "t", TopicArn: "arn" })).toBe(
    "Message\nm\nMessageId\n1\nTimestamp\nt\nTopicArn\narn\nType\nNotification\n",
  );
  expect(snsCanonicalString({ Type: "SubscriptionConfirmation", Message: "m", MessageId: "1", SubscribeURL: "u", Timestamp: "t", Token: "k", TopicArn: "arn" })).toBe(
    "Message\nm\nMessageId\n1\nSubscribeURL\nu\nTimestamp\nt\nToken\nk\nTopicArn\narn\nType\nSubscriptionConfirmation\n",
  );
  expect(isSnsCertUrl("https://sns.us-east-1.amazonaws.com/SimpleNotificationService-abc.pem")).toBe(true);
  expect(isSnsCertUrl("https://sns.cn-north-1.amazonaws.com.cn/SimpleNotificationService-abc.pem")).toBe(true);
  expect(isSnsCertUrl("http://sns.us-east-1.amazonaws.com/x.pem")).toBe(false);
  expect(isSnsCertUrl("https://sns.us-east-1.amazonaws.com.evil.test/x.pem")).toBe(false);
  expect(isSnsCertUrl("https://evil.test/sns.us-east-1.amazonaws.com/x.pem")).toBe(false);
  expect(isSnsCertUrl("https://sns.us-east-1.amazonaws.com:8443/x.pem")).toBe(false);
  expect(isSnsCertUrl("https://sns.us-east-1.amazonaws.com/x.txt")).toBe(false);
});

const dbUrl = process.env.DATABASE_URL;
describe.skipIf(!dbUrl)("webhooks with the database", () => {
  const db = dbUrl ? createDb(dbUrl) : (null as unknown as Db);
  const run = randomUUID().slice(0, 8);
  const addresses: string[] = [];
  const addr = (name: string) => {
    const a = `${name}-${run}@example.test`;
    addresses.push(a);
    return a;
  };
  afterAll(async () => {
    for (const a of addresses) await unsuppressEmail(db, a).catch(() => {});
  });

  describe("resend", () => {
    const secret = `whsec_${randomBytes(24).toString("base64")}`;
    const store = storeWith({ RESEND_WEBHOOK_SECRET: secret });
    const request = (event: unknown, opts: { badSig?: boolean; ts?: number } = {}) => {
      const body = JSON.stringify(event);
      const ts = opts.ts ?? Math.floor(Date.now() / 1000);
      const id = `msg_${randomUUID()}`;
      const sig = createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${ts}.${body}`).digest("base64");
      return new Request("https://api.test/api/webhooks/email/resend", {
        method: "POST",
        headers: { "svix-id": id, "svix-timestamp": String(ts), "svix-signature": `v1,${opts.badSig ? sig.replace(/^./, (c) => (c === "A" ? "B" : "A")) : sig}` },
        body,
      });
    };

    test("a signed bounce suppresses the recipients; a complaint too", async () => {
      const a = addr("resend-bounce");
      const res = await handleResendWebhook(db, request({ type: "email.bounced", data: { to: [a], bounce: { type: "Permanent", subType: "Suppressed", message: "gone" } } }), { store });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, suppressed: 1 });
      expect(await isEmailSuppressed(db, a)).toBe(true);

      const c = addr("resend-complaint");
      expect((await handleResendWebhook(db, request({ type: "email.complained", data: { to: [c] } }), { store })).status).toBe(200);
      const [row] = await db.select().from(schema.emailSuppressions).where(eq(schema.emailSuppressions.email, c));
      expect(row).toMatchObject({ reason: "complaint", provider: "resend" });
    });

    test("bad or stale signatures are refused; transient bounces and other events are ignored; no secret: 503", async () => {
      const a = addr("resend-refused");
      expect((await handleResendWebhook(db, request({ type: "email.bounced", data: { to: [a] } }, { badSig: true }), { store })).status).toBe(401);
      expect((await handleResendWebhook(db, request({ type: "email.bounced", data: { to: [a] } }, { ts: Math.floor(Date.now() / 1000) - 3600 }), { store })).status).toBe(401);
      const transient = await handleResendWebhook(db, request({ type: "email.bounced", data: { to: [a], bounce: { type: "Transient" } } }), { store });
      expect(await transient.json()).toEqual({ ok: true, suppressed: 0 });
      expect((await handleResendWebhook(db, request({ type: "email.delivered", data: { to: [a] } }), { store })).status).toBe(200);
      expect(await isEmailSuppressed(db, a)).toBe(false);
      expect((await handleResendWebhook(db, request({ type: "email.bounced" }), { store: storeWith({}) })).status).toBe(503);
      const notJson = new Request("https://api.test/x", { method: "POST", body: "nope" });
      expect((await handleResendWebhook(db, notJson, { store })).status).toBe(401);
    });
  });

  describe("ses via sns", () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const certUrl = `https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-${run}.pem`;
    const fetched: string[] = [];
    const fetchCert = async (url: string) => (fetched.push(url), pem);
    const topic = "arn:aws:sns:eu-west-1:123456789012:ses-events";

    const snsMessage = (fields: Record<string, string>, version: "1" | "2" = "2", url = certUrl) => {
      const m: Record<string, string> = { MessageId: randomUUID(), Timestamp: new Date().toISOString(), TopicArn: topic, SignatureVersion: version, SigningCertURL: url, ...fields };
      const signer = createSign(version === "1" ? "RSA-SHA1" : "RSA-SHA256");
      signer.update(snsCanonicalString(m)!);
      m.Signature = signer.sign(privateKey, "base64");
      return m;
    };
    const post = (m: unknown) => new Request("https://api.test/api/webhooks/email/ses", { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify(m) });
    const bounce = (email: string, bounceType = "Permanent") =>
      JSON.stringify({ eventType: "Bounce", bounce: { bounceType, bounceSubType: "General", bouncedRecipients: [{ emailAddress: email, diagnosticCode: "smtp; 550 5.1.1 user unknown" }] }, mail: {} });

    test("a signed permanent bounce suppresses the address (signature v2), a complaint too (v1)", async () => {
      const a = addr("ses-bounce");
      const res = await handleSesWebhook(db, post(snsMessage({ Type: "Notification", Message: bounce(a) })), { store: storeWith({ SES_SNS_TOPIC_ARN: topic }), fetchCert });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, suppressed: 1 });
      const [row] = await db.select().from(schema.emailSuppressions).where(eq(schema.emailSuppressions.email, a));
      expect(row).toMatchObject({ reason: "bounce", provider: "ses" });
      expect(row!.detail).toContain("550 5.1.1");

      const c = addr("ses-complaint");
      const complaint = JSON.stringify({ notificationType: "Complaint", complaint: { complainedRecipients: [{ emailAddress: c }], complaintFeedbackType: "abuse" } });
      const res2 = await handleSesWebhook(db, post(snsMessage({ Type: "Notification", Subject: "Amazon SES Email Event Notification", Message: complaint }, "1")), { store: storeWith({ SES_SNS_TOPIC_ARN: topic }), fetchCert });
      expect(res2.status).toBe(200);
      expect(await isEmailSuppressed(db, c)).toBe(true);
      // The certificate was downloaded once and cached.
      expect(fetched).toEqual([certUrl]);
    });

    test("bad signature: 401; foreign certificate host: 401 without fetching; another topic: 403; transient bounce ignored", async () => {
      const a = addr("ses-refused");
      const tampered = { ...snsMessage({ Type: "Notification", Message: bounce("someone@example.test") }), Message: bounce(a) };
      expect((await handleSesWebhook(db, post(tampered), { store: storeWith({ SES_SNS_TOPIC_ARN: topic }), fetchCert })).status).toBe(401);

      const before = fetched.length;
      const evil = snsMessage({ Type: "Notification", Message: bounce(a) }, "2", "https://sns.eu-west-1.amazonaws.com.evil.test/cert.pem");
      expect((await handleSesWebhook(db, post(evil), { store: storeWith({ SES_SNS_TOPIC_ARN: topic }), fetchCert })).status).toBe(401);
      expect(fetched.length).toBe(before);

      const other = await handleSesWebhook(db, post(snsMessage({ Type: "Notification", Message: bounce(a) })), { store: storeWith({ SES_SNS_TOPIC_ARN: "arn:aws:sns:eu-west-1:1:other" }), fetchCert });
      expect(other.status).toBe(403);

      const transient = await handleSesWebhook(db, post(snsMessage({ Type: "Notification", Message: bounce(a, "Transient") })), { store: storeWith({ SES_SNS_TOPIC_ARN: topic }), fetchCert });
      expect(await transient.json()).toEqual({ ok: true, suppressed: 0 });
      expect(await isEmailSuppressed(db, a)).toBe(false);
      expect((await handleSesWebhook(db, new Request("https://api.test/x", { method: "POST", body: "{" }), { store: storeWith({ SES_SNS_TOPIC_ARN: topic }), fetchCert })).status).toBe(400);
    });

    test("a subscription confirmation visits the SubscribeURL only on an SNS host", async () => {
      const visited: string[] = [];
      const fetch = (async (url: string) => (visited.push(String(url)), new Response("<ConfirmSubscriptionResponse/>"))) as unknown as typeof globalThis.fetch;
      const subscribe = "https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=x&Token=abc";
      const ok = await handleSesWebhook(db, post(snsMessage({ Type: "SubscriptionConfirmation", Message: "confirm", SubscribeURL: subscribe, Token: "abc" })), { store: storeWith({ SES_SNS_TOPIC_ARN: topic }), fetchCert, fetch });
      expect(ok.status).toBe(200);
      expect(visited).toEqual([subscribe]);
      const bad = await handleSesWebhook(db, post(snsMessage({ Type: "SubscriptionConfirmation", Message: "confirm", SubscribeURL: "https://evil.test/?Action=x", Token: "abc" })), { store: storeWith({ SES_SNS_TOPIC_ARN: topic }), fetchCert, fetch });
      expect(bad.status).toBe(400);
      expect(visited).toHaveLength(1);
    });
  });
});
