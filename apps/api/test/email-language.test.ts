import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createAuth } from "@terminus/auth";
import { deliverNotifications, type EmailMessage } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { seed } from "../src/seed";

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const emails: EmailMessage[] = [];
let seeded: Awaited<ReturnType<typeof seed>>;
let slug: string;
let auth: ReturnType<typeof createAuth>;

beforeAll(async () => {
  slug = `email-language-${Date.now()}`;
  seeded = await seed(db, slug);
  auth = createAuth({ db, baseURL: "http://test", secret: "test-secret-test-secret-test-secret", trustedOrigins: ["http://localhost:5173"], communitySlug: slug, sendEmail: (m) => void emails.push(m) });
  await auth.handler(new Request("http://test/api/auth/sign-in/email", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:5173" }, body: JSON.stringify({ email: seeded.logins.member.email, password: seeded.logins.member.password }) }));
  await db.update(schema.actors).set({ language: "en" }).where(eq(schema.actors.id, seeded.actors.member.id));
});

test("sign-in OTP follows the member's language", async () => {
  const response = await auth.handler(new Request("http://test/api/auth/email-otp/send-verification-otp", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:5173" }, body: JSON.stringify({ email: seeded.logins.member.email, type: "sign-in" }) }));
  expect(response.status).toBe(200);
  const mail = emails.at(-1)!;
  expect(mail.language).toBe("en");
  expect(mail.subject).toMatch(/^Code \d{6}$/);
  expect(mail.text).toContain("Your code (valid for 5 minutes):");
});

test("notification email follows the recipient's language", async () => {
  const [notification] = await db.insert(schema.notifications).values({ recipientId: seeded.actors.member.id, actorId: seeded.actors.admin.id, type: "post.commented", subjectType: "post", subjectId: seeded.actors.member.id, email: true }).returning();
  await deliverNotifications(db, [notification!.id], { sendEmail: (m) => void emails.push(m), webUrl: "https://web.test" });
  const mail = emails.at(-1)!;
  expect(mail.language).toBe("en");
  expect(mail.subject).toContain("commented on your post");
  expect(mail.text).toContain("View: https://web.test/");
  expect(mail.text).toContain("Notification settings:");
});

afterAll(() => db.$client.end());
