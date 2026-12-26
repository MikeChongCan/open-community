import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { AwsV4Signer } from "aws4fetch";
import { eq } from "drizzle-orm";
import nodemailer from "nodemailer";
import { createDb, schema, type Db } from "@terminus/db";
import type { Ctx } from "./context";
import {
  createMailer,
  EmailSendError,
  emailTransportFromConfig,
  emailTransportFromEnv,
  fallbackEmailBrand,
  isEmailSuppressed,
  logTransport,
  emailFontFamilies,
  renderEmailHtml,
  resendTransport,
  sesTransport,
  settingsTransport,
  smtpTransport,
  suppressEmail,
  purchaseConfirmationEmail,
  signInCodeEmail,
  testEmailSettings,
  unsuppressEmail,
  withActionLink,
  type EmailTransport,
  type OutgoingEmail,
} from "./email";
import { SettingsStore } from "./settings";
import { describeNotification, emailFooter, notificationHeadline, oneClickUnsubscribeUrl } from "./notification-delivery";
import { formatEventTime } from "./event-calendar";
import { formatPrice } from "./purchases";
import { i18nFor } from "@terminus/i18n/server";

// A few zh-CN messages, loaded here so the tests see translated output before the real catalogs are filled in.
i18nFor("zh-CN").load("zh-CN", {
  "{label}: {link}": "{label}：{link}",
  "Sent by {brand}.": "此邮件由 {brand} 发送。",
  "You're enrolled: {course}": "购买成功：{course}",
  "{name} {action}": "{name} {action}",
  "commented on your post": "评论了你的帖子",
});

const brand = { name: "知了社区", color: "#0F766E", logoUrl: "https://cdn.example.com/logo.png" };

function fakeTransport() {
  const sent: OutgoingEmail[] = [];
  const transport: EmailTransport = { name: "fake", send: async (m) => void sent.push(m) };
  return { sent, transport };
}

test("template: community name and brand colour, buttons for action lines, footer split off, text escaped", () => {
  const html = renderEmailHtml(
    { subject: "s", text: "Ann 评论了你的帖子 <b>\n\n查看：https://web.test/posts/1\n\n—\n管理通知：https://web.test/settings/notifications", language: "zh-CN" },
    brand,
  );
  expect(html).toContain("知了社区");
  expect(html).toContain("#0F766E");
  expect(html).toContain('<img src="https://cdn.example.com/logo.png"');
  expect(html).toContain("&lt;b&gt;");
  expect(html).not.toContain("<b>");
  expect(html).toMatch(/<a href="https:\/\/web\.test\/posts\/1" style="display:inline-block;background:#0F766E[^>]*>查看<\/a>/);
  expect(html).toContain('<a href="https://web.test/settings/notifications" style="color:#6b6560');
  expect(html).toContain('lang="zh-CN"');
});

test("template: Traditional Chinese uses TC font families; other languages keep the simplified ones", () => {
  expect(emailFontFamilies("zh-TW")).toEqual({
    sans: "-apple-system,BlinkMacSystemFont,'PingFang TC','Noto Sans TC','Microsoft JhengHei',sans-serif",
    display: "Newsreader,'Noto Serif TC',Georgia,serif",
  });
  expect(emailFontFamilies("zh-CN").sans).toContain("PingFang SC");
  expect(emailFontFamilies(undefined).display).toContain("Noto Serif SC");
  const html = renderEmailHtml({ subject: "s", text: "一封信", language: "zh-TW" }, brand);
  expect(html).toContain("PingFang TC");
  expect(html).toContain("Noto Serif TC");
  expect(html).not.toContain("PingFang SC");
});

test("template: a sign-in code is shown large; an unknown colour falls back to the default", () => {
  const html = renderEmailHtml({ subject: "验证码", text: "你的验证码：\n\n123456", code: "123456" }, { ...brand, color: "red" });
  expect(html).toMatch(/font-size:32px[^>]*>123456</);
  expect(html).toContain("#3354E8");
});

test("mailer: HTML rendered from the text, List-Unsubscribe headers for optional mail, brand per community", async () => {
  const { sent, transport } = fakeTransport();
  const looked: (string | undefined)[] = [];
  const send = createMailer({ transport, from: "知了 <noreply@zhile.test>", brand: async (id) => (looked.push(id), brand) });
  await send({ to: "a@x.test", subject: "周报", text: "本周热帖\n\n—\n退订：https://web.test/unsubscribe/t", communityId: "c1", unsubscribeUrl: "https://web.test/api/public/unsubscribe/t" });
  await send({ to: "b@x.test", subject: "验证码 111111", text: "你的验证码：\n\n111111", code: "111111" });
  await send({ to: "c@x.test", subject: "again", text: "hi", communityId: "c1" });
  expect(sent[0]).toMatchObject({
    from: "知了 <noreply@zhile.test>",
    to: "a@x.test",
    subject: "周报",
    headers: { "List-Unsubscribe": "<https://web.test/api/public/unsubscribe/t>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  });
  expect(sent[0]!.text).toContain("本周热帖");
  expect(sent[0]!.html).toContain("知了社区");
  // Sign-in mail is not optional: no unsubscribe headers. The dev log transport prints `text`, which keeps the code.
  expect(sent[1]!.headers).toEqual({});
  expect(sent[1]!.text).toContain("111111");
  // Brands are cached per community.
  expect(looked).toEqual(["c1", undefined]);
});

test("mailer: a logo stored as a same-origin /files/ path is made absolute with the web address", async () => {
  const { sent, transport } = fakeTransport();
  const send = createMailer({ transport, from: "x@y.test", webUrl: "https://web.test", brand: async () => ({ ...brand, logoUrl: "/files/public/c1/logo.png" }) });
  await send({ to: "a@x.test", subject: "s", text: "t" });
  expect(sent[0]!.html).toContain('<img src="https://web.test/files/public/c1/logo.png"');
});

test("mailer: transport errors reach the caller", async () => {
  const send = createMailer({ transport: { name: "down", send: () => Promise.reject(new Error("down")) }, from: "x@y.test", brand: async () => brand });
  await expect(send({ to: "a@x.test", subject: "s", text: "t" })).rejects.toThrow("down");
});

test("resend: posts the message to the API with the key; a non-2xx answer throws", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  let status = 200;
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(status === 200 ? '{"id":"e1"}' : '{"message":"invalid from"}', { status });
  }) as unknown as typeof globalThis.fetch;
  const t = resendTransport({ apiKey: "re_test", fetch });
  const m = { from: "f@x.test", to: "a@x.test", subject: "s", text: "t", html: "<p>t</p>", headers: { "List-Unsubscribe": "<u>" } };
  await t.send(m);
  expect(calls[0]!.url).toBe("https://api.resend.com/emails");
  expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer re_test");
  expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ from: "f@x.test", to: ["a@x.test"], subject: "s", text: "t", html: "<p>t</p>", headers: { "List-Unsubscribe": "<u>" } });
  status = 422;
  await expect(t.send(m)).rejects.toThrow("Resend: 422");
});

test("smtp: nodemailer builds a multipart message with both versions and the headers", async () => {
  const transporter = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
  const raw: string[] = [];
  const t = smtpTransport({ transporter: { sendMail: async (m: nodemailer.SendMailOptions) => raw.push(String((await transporter.sendMail(m)).message)) } as unknown as nodemailer.Transporter });
  await t.send({ from: "f@x.test", to: "a@x.test", subject: "验证码", text: "123456", html: "<p>123456</p>", headers: { "List-Unsubscribe": "<https://u>" } });
  expect(raw[0]).toContain("multipart/alternative");
  expect(raw[0]).toContain("text/html");
  expect(raw[0]).toContain("List-Unsubscribe: <https://u>");
  expect(raw[0]).toContain("To: a@x.test");
});

test("environment: log by default; providers need EMAIL_FROM and their secret", () => {
  expect(emailTransportFromEnv({}).transport.name).toBe("log");
  expect(() => emailTransportFromEnv({ EMAIL_PROVIDER: "resend" })).toThrow("EMAIL_FROM");
  expect(() => emailTransportFromEnv({ EMAIL_PROVIDER: "carrier-pigeon", EMAIL_FROM: "a@b.c" })).toThrow("Unknown EMAIL_PROVIDER");
  const saved = { ...process.env };
  try {
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_KEY_FILE;
    expect(() => emailTransportFromEnv({ EMAIL_PROVIDER: "resend", EMAIL_FROM: "a@b.c" })).toThrow("RESEND_API_KEY");
    process.env.RESEND_API_KEY = "re_x";
    expect(emailTransportFromEnv({ EMAIL_PROVIDER: "resend", EMAIL_FROM: "a@b.c" })).toMatchObject({ from: "Community <a@b.c>", transport: { name: "resend" } });
    process.env.SMTP_URL = "smtp://u:p@127.0.0.1:2525";
    expect(emailTransportFromEnv({ EMAIL_PROVIDER: "smtp", EMAIL_FROM: "a@b.c" }).transport.name).toBe("smtp");
  } finally {
    process.env = saved;
  }
});

test("environment: the sender's display name comes from the brand", () => {
  expect(emailTransportFromEnv({}).from).toBe("Community <noreply@localhost>");
  expect(emailTransportFromEnv({ BRAND_NAME: "Acme Academy", EMAIL_FROM: "noreply@x.test" }).from).toBe("Acme Academy <noreply@x.test>");
  // A name written in EMAIL_FROM stays, unless BRAND_EMAIL_FROM_NAME asks for another.
  expect(emailTransportFromEnv({ BRAND_NAME: "Acme Academy", EMAIL_FROM: "Ops <noreply@x.test>" }).from).toBe("Ops <noreply@x.test>");
  expect(emailTransportFromEnv({ BRAND_EMAIL_FROM_NAME: "Acme Academy Team", EMAIL_FROM: "Ops <noreply@x.test>" }).from).toBe("Acme Academy Team <noreply@x.test>");
});

test("action link: added once; a bare link line gives way to the button, a link inside a sentence stays", () => {
  const link = "https://web.test/events/1";
  expect(withActionLink("Hello", "View", link)).toEqual(["Hello", "", `View: ${link}`]);
  expect(withActionLink("", "View", link)).toEqual(["", `View: ${link}`]);
  expect(withActionLink(`Starting soon\nLocation: online\n${link}`, "View", link)).toEqual(["Starting soon", "Location: online", "", `View: ${link}`]);
  expect(withActionLink(`The entrance is here: ${link} be on time`, "View", link)).toEqual([`The entrance is here: ${link} be on time`]);
  // The line's colon is the language's own (full-width in Chinese once the catalog says so).
  expect(withActionLink("你好", "查看", link, "zh-CN")).toEqual(["你好", "", `查看：${link}`]);
});

test("email app links are absolute when configured and omitted without a web URL", async () => {
  const actorId = "0190a3a0-0000-7000-8000-000000000001";
  const configured = { webUrl: "https://web.test/community/", secret: "email-secret" };
  const footer = emailFooter(configured, actorId, "weekly");
  expect(footer).toContain("https://web.test/community/settings/notifications");
  expect(footer).toContain("https://web.test/community/unsubscribe/");
  expect(oneClickUnsubscribeUrl(configured, actorId, "weekly")).toStartWith("https://web.test/community/api/public/unsubscribe/");

  expect(emailFooter({ secret: "email-secret" }, actorId, "weekly")).toBe("—");
  expect(oneClickUnsubscribeUrl({ secret: "email-secret" }, actorId, "weekly")).toBeUndefined();
  const html = renderEmailHtml({ subject: "s", text: "查看：/posts/post-1" }, brand);
  expect(html).not.toContain('href="/posts/post-1"');
  expect(renderEmailHtml({ subject: "s", text: "内容", unsubscribeUrl: "/unsubscribe/token" }, brand)).not.toContain('href="/unsubscribe/token"');

  const { sent, transport } = fakeTransport();
  const send = createMailer({ transport, from: "noreply@web.test", brand: async () => brand });
  await send({ to: "a@x.test", subject: "s", text: "内容", unsubscribeUrl: "/unsubscribe/token" });
  expect(sent[0]!.headers).toEqual({});
});

test("English template renders action buttons and translated footer", () => {
  for (const label of ["View", "Sign in", "Open lesson", "Accept invitation"]) {
    const text = withActionLink("Hello", label, "https://web.test/path", "en").join("\n");
    const html = renderEmailHtml({ subject: "Hello", text, language: "en", unsubscribeUrl: "https://web.test/unsubscribe" }, brand);
    expect(html).toContain('lang="en"');
    expect(html).toContain(`>${label}</a>`);
    expect(html).toContain(">Unsubscribe</a>");
    expect(html).toContain("Sent by 知了社区.");
  }
  expect(renderEmailHtml({ subject: "s", text: "t" }, brand)).toContain("Sent by 知了社区.");
  expect(renderEmailHtml({ subject: "s", text: "t", language: "zh-CN" }, brand)).toContain("此邮件由 知了社区 发送。");
});

test("emails in every locale: language tag, translated words, and the locale's own number and date formats", () => {
  for (const language of ["zh-TW", "fr"] as const) {
    const m = purchaseConfirmationEmail({ to: "a@x.test", language, kind: "course", subscription: false, name: "AI 101", priceDisplay: formatPrice(4900, "usd", language), url: "https://web.test/courses/1" });
    expect(m.language).toBe(language);
    expect(renderEmailHtml({ ...m }, brand)).toContain(`lang="${language}"`);
    // A button line for the course: drawn as a button whatever the language.
    expect(renderEmailHtml({ ...m }, brand)).toContain('<a href="https://web.test/courses/1" style="display:inline-block');
  }
  expect(formatPrice(4900, "usd", "fr").replace(/[\u00a0\u202f]/g, " ")).toBe("49,00 $US");
  expect(formatPrice(4900, "usd", "zh-TW")).toBe("US$49.00");
  expect(formatPrice(4900, "usd", "en")).toBe("$49.00");
  // Words come from the server catalog in each locale.
  const nbsp = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");
  expect(signInCodeEmail("en", "123456").subject).toBe("Code 123456");
  expect(signInCodeEmail("zh-TW", "123456").subject).toBe("驗證碼 123456");
  expect(signInCodeEmail("es", "123456").subject).toBe("Código 123456");
  expect(signInCodeEmail("zh-TW", "123456").text.split("\n")).toContain("123456");
  const subject = (language: "en" | "zh-CN" | "zh-TW" | "es" | "fr") => nbsp(purchaseConfirmationEmail({ to: "a@x.test", language, kind: "course", subscription: false, name: "AI 101", priceDisplay: "$49.00", url: "https://web.test/c" }).subject);
  expect(subject("en")).toBe("You're enrolled: AI 101");
  expect(subject("zh-CN")).toBe("购买成功：AI 101");
  expect(subject("zh-TW")).toBe("購買成功：AI 101");
  expect(subject("es")).toBe("Ya estás inscrito: AI 101");
  expect(subject("fr")).toBe("Vous êtes inscrit : AI 101");
});

test("notification headlines: who did it, then what happened, in the recipient's language", () => {
  expect(notificationHeadline("en", "Ana", "post.commented")).toBe("Ana commented on your post");
  expect(notificationHeadline("fr", "Ana", "post.commented")).toBe("Ana a commenté votre publication");
  expect(notificationHeadline("es", "Ana", "post.commented")).toBe("Ana comentó tu publicación");
  expect(notificationHeadline("zh-TW", "Ana", "post.commented")).toBe("Ana 在你的貼文中留言");
  expect(notificationHeadline("zh-CN", "Ana", "post.commented")).toBe("Ana 评论了你的帖子");
  expect(notificationHeadline("zh-CN", null, "post.commented")).toBe("评论了你的帖子");
});

// --- Providers (issue #42) -----------------------------------------------------------------------

type Call = { url: string; init: RequestInit };
function scriptedFetch(responses: (() => Response)[]) {
  const calls: Call[] = [];
  let i = 0;
  const fetch = (async (url: string | URL, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return responses[Math.min(i++, responses.length - 1)]!();
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}

const outgoing: OutgoingEmail = { from: "Community <noreply@example.com>", to: "Ann@X.test", subject: "Hello", text: "Hi", html: "<p>Hi</p>", headers: { "List-Unsubscribe": "<https://u.test/1>" } };
const sesOk = () => new Response('{"MessageId":"0100-ses-id"}', { status: 200, headers: { "content-type": "application/json" } });
const sesFail = (status: number, type: string, message: string, asHeader = true) => () =>
  new Response(JSON.stringify(asHeader ? { message } : { __type: `com.amazonaws.ses#${type}`, Message: message }), {
    status,
    headers: asHeader ? { "x-amzn-ErrorType": `${type}:http://internal.amazon.com/coral/com.amazon.coral.service/` } : {},
  });
const SES_KEYS = { region: "eu-west-1", accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" };

async function sendError(t: EmailTransport, m: OutgoingEmail = outgoing) {
  try {
    await t.send(m);
  } catch (error) {
    return error as EmailSendError;
  }
  throw new Error("expected the send to fail");
}

describe("log transport", () => {
  test("prints the one-click unsubscribe headers of optional mail", async () => {
    const lines: string[] = [];
    const original = console.log;
    console.log = (line: string) => void lines.push(line);
    try {
      const send = createMailer({ transport: logTransport, from: "a@example.com", brand: async () => fallbackEmailBrand() });
      await send({ to: "b@example.com", subject: "Hi", text: "Body", unsubscribeUrl: "https://example.com/u/1" });
      await send({ to: "c@example.com", subject: "Code", text: "123456" });
    } finally {
      console.log = original;
    }
    expect(lines[0]).toContain("List-Unsubscribe: <https://example.com/u/1>\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\nBody");
    expect(lines[1]).not.toContain("List-Unsubscribe");
  });
});

describe("ses", () => {
  test("SigV4-signed SendEmail v2 request with headers and configuration set; returns the MessageId", async () => {
    const { calls, fetch } = scriptedFetch([sesOk]);
    const t = sesTransport({ ...SES_KEYS, configurationSet: "terminus-events", fetch });
    expect(t.name).toBe("ses");
    expect(await t.send(outgoing)).toEqual({ messageId: "0100-ses-id" });
    const { url, init } = calls[0]!;
    expect(url).toBe("https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails");
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    const date = headers.get("x-amz-date")!;
    expect(date).toMatch(/^\d{8}T\d{6}Z$/);
    const auth = headers.get("authorization")!;
    expect(auth).toMatch(
      new RegExp(`^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/${date.slice(0, 8)}/eu-west-1/ses/aws4_request, SignedHeaders=[a-z0-9;-]*host[a-z0-9;-]*, Signature=[0-9a-f]{64}$`),
    );
    expect(auth).toContain("x-amz-date");
    expect(auth).not.toContain(SES_KEYS.secretAccessKey);
    expect(JSON.parse(init.body as string)).toEqual({
      FromEmailAddress: "Community <noreply@example.com>",
      Destination: { ToAddresses: ["Ann@X.test"] },
      Content: {
        Simple: {
          Subject: { Data: "Hello", Charset: "UTF-8" },
          Body: { Text: { Data: "Hi", Charset: "UTF-8" }, Html: { Data: "<p>Hi</p>", Charset: "UTF-8" } },
          Headers: [{ Name: "List-Unsubscribe", Value: "<https://u.test/1>" }],
        },
      },
      ConfigurationSetName: "terminus-events",
    });
    // The signature is the deterministic SigV4 of this request at that time.
    const expected = await new AwsV4Signer({
      method: "POST",
      url,
      headers: { "content-type": "application/json" },
      body: init.body as string,
      accessKeyId: SES_KEYS.accessKeyId,
      secretAccessKey: SES_KEYS.secretAccessKey,
      service: "ses",
      region: "eu-west-1",
      datetime: date,
    }).sign();
    expect(auth).toBe(expected.headers.get("authorization")!);
  });

  test("no Headers or ConfigurationSetName when there are none; an invalid region is refused", async () => {
    const { calls, fetch } = scriptedFetch([sesOk]);
    await sesTransport({ ...SES_KEYS, fetch }).send({ ...outgoing, headers: {} });
    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body.ConfigurationSetName).toBeUndefined();
    expect(body.Content.Simple.Headers).toBeUndefined();
    expect(() => sesTransport({ ...SES_KEYS, region: "evil.com/x" })).toThrow("Invalid SES region");
  });

  test("errors: unverified sender, sandbox recipient, MAIL FROM, credentials, suspended account", async () => {
    const run = async (res: () => Response) => sendError(sesTransport({ ...SES_KEYS, ...scriptedFetch([res]) }));
    const unverified = await run(
      sesFail(400, "MessageRejected", "Email address is not verified. The following identities failed the check in region EU-WEST-1: noreply@example.com"),
    );
    expect(unverified).toBeInstanceOf(EmailSendError);
    expect(unverified).toMatchObject({ provider: "ses", code: "unverified_sender", status: 400, retryable: false });
    const domain = await run(sesFail(400, "MessageRejected", "Email address is not verified. The following identities failed the check in region EU-WEST-1: example.com", false));
    expect(domain.code).toBe("unverified_sender");
    const sandbox = await run(sesFail(400, "MessageRejected", "Email address is not verified. The following identities failed the check in region EU-WEST-1: ann@x.test"));
    expect(sandbox.code).toBe("sandbox");
    expect(sandbox.message).toContain("sandbox");
    expect((await run(sesFail(400, "MailFromDomainNotVerifiedException", "MAIL FROM domain not verified"))).code).toBe("unverified_sender");
    const auth = await run(sesFail(403, "InvalidClientTokenId", `The security token included in the request is invalid. ${SES_KEYS.secretAccessKey}`, false));
    expect(auth).toMatchObject({ code: "auth", status: 403 });
    expect(auth.message).not.toContain(SES_KEYS.secretAccessKey);
    expect((await run(sesFail(403, "SignatureDoesNotMatch", "The request signature we calculated does not match"))).code).toBe("auth");
    expect((await run(sesFail(400, "AccountSuspendedException", "suspended"))).code).toBe("rejected");
    expect((await run(sesFail(400, "SendingPausedException", "paused"))).code).toBe("rejected");
    expect((await run(sesFail(400, "BadRequestException", "Missing FromEmailAddress"))).code).toBe("invalid_request");
  });

  test("throttling is retried with backoff, then succeeds", async () => {
    const sleeps: number[] = [];
    const { calls, fetch } = scriptedFetch([sesFail(429, "TooManyRequestsException", "Too many requests"), sesFail(400, "LimitExceededException", "Maximum sending rate exceeded."), sesOk]);
    const t = sesTransport({ ...SES_KEYS, fetch, sleep: async (ms) => void sleeps.push(ms) });
    expect(await t.send(outgoing)).toEqual({ messageId: "0100-ses-id" });
    expect(calls).toHaveLength(3);
    expect(sleeps).toHaveLength(2);
    expect(sleeps[0]!).toBeGreaterThanOrEqual(125);
    expect(sleeps[0]!).toBeLessThanOrEqual(250);
    expect(sleeps[1]!).toBeGreaterThanOrEqual(250);
    expect(sleeps[1]!).toBeLessThanOrEqual(500);
    // Each attempt is signed afresh.
    expect(new Headers(calls[2]!.init.headers).get("authorization")).toStartWith("AWS4-HMAC-SHA256");
  });

  test("throttling that never ends gives up with a throttled error", async () => {
    const sleeps: number[] = [];
    const { calls, fetch } = scriptedFetch([sesFail(400, "ThrottlingException", "Rate exceeded")]);
    const error = await sendError(sesTransport({ ...SES_KEYS, fetch, maxRetries: 2, sleep: async (ms) => void sleeps.push(ms) }));
    expect(error).toMatchObject({ code: "throttled", retryable: true });
    expect(calls).toHaveLength(3);
    expect(sleeps).toHaveLength(2);
  });
});

describe("resend", () => {
  const resendFail = (status: number, body: Record<string, unknown>) => () => new Response(JSON.stringify(body), { status });

  test("returns the id; classifies errors without echoing the key", async () => {
    const { fetch } = scriptedFetch([() => new Response('{"id":"re-123"}', { status: 200 })]);
    expect(await resendTransport({ apiKey: "re_secret_key_1", fetch }).send(outgoing)).toEqual({ messageId: "re-123" });
    const run = (res: () => Response) => sendError(resendTransport({ apiKey: "re_secret_key_1", ...scriptedFetch([res]) }));
    expect(
      await run(resendFail(403, { statusCode: 403, name: "validation_error", message: "The example.com domain is not verified. Please, add and verify your domain on https://resend.com/domains" })),
    ).toMatchObject({ code: "unverified_sender", status: 403 });
    expect((await run(resendFail(403, { name: "validation_error", message: "You can only send testing emails to your own email address" }))).code).toBe("sandbox");
    const auth = await run(resendFail(401, { name: "missing_api_key", message: "API key re_secret_key_1 is invalid" }));
    expect(auth.code).toBe("auth");
    expect(auth.message).not.toContain("re_secret_key_1");
    expect((await run(resendFail(403, { name: "restricted_api_key", message: "This API key is restricted to only send emails" }))).code).toBe("auth");
    expect((await run(resendFail(422, { name: "validation_error", message: "Invalid `to` field" }))).code).toBe("invalid_request");
    expect((await run(resendFail(429, { name: "daily_quota_exceeded", message: "quota" }))).code).toBe("rejected");
  });

  test("rate limits are retried with backoff", async () => {
    const sleeps: number[] = [];
    const { calls, fetch } = scriptedFetch([resendFail(429, { name: "rate_limit_exceeded", message: "Too many requests" }), () => new Response('{"id":"re-9"}')]);
    expect(await resendTransport({ apiKey: "re_x", fetch, sleep: async (ms) => void sleeps.push(ms) }).send(outgoing)).toEqual({ messageId: "re-9" });
    expect(calls).toHaveLength(2);
    expect(sleeps).toHaveLength(1);
  });
});

test("config: ses needs its keys; clear errors name the setting, never a value", () => {
  expect(emailTransportFromConfig({ provider: "ses", from: "a@b.test", sesAccessKeyId: "AKID", sesSecretAccessKey: "s3cr3t-value" }).transport.name).toBe("ses");
  expect(() => emailTransportFromConfig({ provider: "ses", from: "a@b.test", sesAccessKeyId: "AKID" })).toThrow("SES_SECRET_ACCESS_KEY");
  expect(() => emailTransportFromConfig({ provider: "ses", from: "a@b.test" })).toThrow("email.sesAccessKeyId");
  expect(() => emailTransportFromConfig({ provider: "ses" })).toThrow("email.from");
  expect(emailTransportFromEnv({ EMAIL_PROVIDER: "ses", EMAIL_FROM: "a@b.test", SES_REGION: "ap-southeast-1", SES_ACCESS_KEY_ID: "AKID", SES_SECRET_ACCESS_KEY: "x" }).transport.name).toBe("ses");
});

/** A settings store over an in-memory "database" with no rows: only the env object and defaults apply. */
const emptyDb = { select: () => ({ from: () => Promise.resolve([]) }) } as unknown as Db;

test("settings transport: switching provider swaps the transport without a restart", async () => {
  const env: Record<string, string | undefined> = { EMAIL_PROVIDER: "resend", EMAIL_FROM: "Hub <hub@example.com>", RESEND_API_KEY: "re_1" };
  const store = new SettingsStore(emptyDb, { env, ttlMs: 0 });
  const { calls, fetch } = scriptedFetch([() => new Response('{"id":"re-1","MessageId":"ses-1"}')]);
  const transport = settingsTransport(store, { fetch });
  const send = createMailer({ transport, from: () => transport.from(), brand: async () => brand });

  await send({ to: "a@x.test", subject: "one", text: "t" });
  expect(transport.name).toBe("resend");
  expect(calls[0]!.url).toBe("https://api.resend.com/emails");
  expect(JSON.parse(calls[0]!.init.body as string).from).toBe("Hub <hub@example.com>");

  Object.assign(env, { EMAIL_PROVIDER: "ses", SES_REGION: "us-west-2", SES_ACCESS_KEY_ID: "AKID", SES_SECRET_ACCESS_KEY: "secret", EMAIL_FROM: "New <new@example.com>" });
  await send({ to: "a@x.test", subject: "two", text: "t" });
  expect(transport.name).toBe("ses");
  expect(calls[1]!.url).toBe("https://email.us-west-2.amazonaws.com/v2/email/outbound-emails");
  expect(JSON.parse(calls[1]!.init.body as string).FromEmailAddress).toBe("New <new@example.com>");

  // Incomplete settings fail the send with a clear message; fixing them recovers.
  delete env.EMAIL_FROM;
  await expect(send({ to: "a@x.test", subject: "three", text: "t" })).rejects.toThrow("EMAIL_FROM");
  env.EMAIL_PROVIDER = "log";
  await send({ to: "a@x.test", subject: "four", text: "t" });
  expect(transport.name).toBe("log");
  expect(calls).toHaveLength(2);
});

test("settings transport: the sender's display name follows the brand name saved in the settings center", async () => {
  const rows = [{ key: "brand.name", value: "Saved Brand", encrypted: false, updatedAt: new Date(), updatedBy: null }];
  const brandDb = { select: () => ({ from: () => Promise.resolve(rows) }) } as unknown as Db;
  const env: Record<string, string | undefined> = { EMAIL_FROM: "noreply@x.test" };
  const transport = settingsTransport(new SettingsStore(brandDb, { env, ttlMs: 0 }));
  expect(await transport.from()).toBe("Saved Brand <noreply@x.test>");
  // The environment wins over the saved brand, and a name in EMAIL_FROM stays.
  env.BRAND_NAME = "Env Brand";
  expect(await transport.from()).toBe("Env Brand <noreply@x.test>");
  env.EMAIL_FROM = "Ops <noreply@x.test>";
  expect(await transport.from()).toBe("Ops <noreply@x.test>");
});

const dbUrl = process.env.DATABASE_URL;
describe.skipIf(!dbUrl)("with the database", () => {
  const db = dbUrl ? createDb(dbUrl) : (null as unknown as Db);
  const run = randomUUID().slice(0, 8);
  const cleanup: (() => Promise<unknown>)[] = [];
  afterAll(async () => {
    for (const c of cleanup) await c().catch(() => {});
  });

  test("suppression: mail to a bounced address is skipped (not thrown) until it is unsuppressed", async () => {
    const email = `bounced-${run}@example.test`;
    cleanup.push(() => unsuppressEmail(db, email));
    const { sent, transport } = fakeTransport();
    const send = createMailer({ db, transport, from: "x@example.test", brand: async () => brand });
    expect(await isEmailSuppressed(db, email)).toBe(false);
    await suppressEmail(db, { email: `Bounced <${email.toUpperCase()}>`, reason: "bounce", provider: "ses", detail: "General" });
    expect(await isEmailSuppressed(db, email)).toBe(true);
    await send({ to: email, subject: "s", text: "t" });
    await send({ to: email.toUpperCase(), subject: "s", text: "t" });
    expect(sent).toHaveLength(0);
    await send({ to: `ok-${run}@example.test`, subject: "s", text: "t" });
    expect(sent).toHaveLength(1);
    expect(await unsuppressEmail(db, email)).toBe(true);
    await send({ to: email, subject: "s", text: "t" });
    expect(sent).toHaveLength(2);
  });

  test("test send: admins get the provider's message id or the classified error", async () => {
    const slug = `email-test-${run}`;
    const [community] = await db.insert(schema.communities).values({ slug, name: "Email Test" }).returning();
    cleanup.push(() => db.delete(schema.communities).where(eq(schema.communities.id, community!.id)));
    const env: Record<string, string | undefined> = { EMAIL_PROVIDER: "resend", EMAIL_FROM: "Hub <hub@example.com>", RESEND_API_KEY: "re_very_secret_key" };
    const ctx = {
      db,
      viewer: { id: randomUUID(), communityId: community!.id, kind: "human", role: "admin" },
      communitySlug: slug,
      settings: new SettingsStore(db, { env, ttlMs: 0 }),
    } as unknown as Ctx;

    const ok = scriptedFetch([() => new Response('{"id":"re-test-1"}')]);
    expect(await testEmailSettings(ctx, { to: "admin@example.com" }, { fetch: ok.fetch })).toEqual({
      ok: true,
      provider: "resend",
      from: "Hub <hub@example.com>",
      messageId: "re-test-1",
      error: null,
    });
    const body = JSON.parse(ok.calls[0]!.init.body as string);
    expect(body.to).toEqual(["admin@example.com"]);
    expect(body.html).toContain("Email Test");

    const bad = scriptedFetch([() => new Response(JSON.stringify({ message: "The example.com domain is not verified re_very_secret_key" }), { status: 403 })]);
    const failed = await testEmailSettings(ctx, { to: "admin@example.com" }, { fetch: bad.fetch });
    expect(failed).toMatchObject({ ok: false, provider: "resend", messageId: null, error: { code: "unverified_sender" } });
    expect(failed.error!.message).not.toContain("re_very_secret_key");

    Object.assign(env, { EMAIL_PROVIDER: "ses", RESEND_API_KEY: undefined });
    expect(await testEmailSettings(ctx, { to: "admin@example.com" })).toMatchObject({ ok: false, provider: "ses", error: { code: "not_configured" } });

    await expect(testEmailSettings({ ...ctx, viewer: { ...ctx.viewer, role: "member" } } as Ctx, { to: "admin@example.com" })).rejects.toThrow();
    await expect(testEmailSettings(ctx, { to: "not-an-address" })).rejects.toThrow("email address");
  });
});

test("describeNotification formats event time in the recipient's language instead of the stored community-default name", () => {
  const startsAt = new Date("2026-10-17T12:00:00.000Z");
  const data = {
    // Stored in the community's default language (en), while the recipient reads zh-CN.
    name: `Book club (${formatEventTime(startsAt, "Asia/Shanghai", { withZone: true, locale: "en" })})`,
    eventTitle: "Book club",
    startsAt: startsAt.toISOString(),
    timezone: "Asia/Shanghai",
  };
  const zh = describeNotification({ type: "event.invited", data }, "Ada", "zh-CN");
  expect(zh.detail).toContain("Book club");
  expect(zh.detail).toContain(formatEventTime(startsAt, "Asia/Shanghai", { withZone: true, locale: "zh-CN" }));
  expect(zh.detail).not.toContain("Oct");

  const en = describeNotification({ type: "event.invited", data }, "Ada", "en");
  expect(en.detail).toContain(formatEventTime(startsAt, "Asia/Shanghai", { withZone: true, locale: "en" }));

  // Old rows without startsAt keep showing the stored name.
  const legacy = describeNotification({ type: "event.invited", data: { name: "Legacy Event (Sat, Oct 17)" } }, "Ada", "zh-CN");
  expect(legacy.detail).toBe("Legacy Event (Sat, Oct 17)");
});
