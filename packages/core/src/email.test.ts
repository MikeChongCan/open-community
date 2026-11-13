import { expect, test } from "bun:test";
import nodemailer from "nodemailer";
import { createMailer, emailTransportFromEnv, renderEmailHtml, resendTransport, smtpTransport, withActionLink, type EmailTransport, type OutgoingEmail } from "./email";
import { emailFooter, oneClickUnsubscribeUrl } from "./notification-delivery";

const brand = { name: "知了社区", color: "#0F766E", logoUrl: "https://cdn.example.com/logo.png" };

function fakeTransport() {
  const sent: OutgoingEmail[] = [];
  const transport: EmailTransport = { name: "fake", send: async (m) => void sent.push(m) };
  return { sent, transport };
}

test("template: community name and brand colour, buttons for action lines, footer split off, text escaped", () => {
  const html = renderEmailHtml(
    { subject: "s", text: "Ann 评论了你的帖子 <b>\n\n查看：https://web.test/posts/1\n\n—\n管理通知：https://web.test/settings/notifications" },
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
    expect(emailTransportFromEnv({ EMAIL_PROVIDER: "resend", EMAIL_FROM: "a@b.c" })).toMatchObject({ from: "a@b.c", transport: { name: "resend" } });
    process.env.SMTP_URL = "smtp://u:p@127.0.0.1:2525";
    expect(emailTransportFromEnv({ EMAIL_PROVIDER: "smtp", EMAIL_FROM: "a@b.c" }).transport.name).toBe("smtp");
  } finally {
    process.env = saved;
  }
});

test("action link: added once; a bare link line gives way to the button, a link inside a sentence stays", () => {
  const link = "https://web.test/events/1";
  expect(withActionLink("你好", "查看", link)).toEqual(["你好", "", `查看：${link}`]);
  expect(withActionLink("", "查看", link)).toEqual(["", `查看：${link}`]);
  expect(withActionLink(`活动快开始了\n地点：线上\n${link}`, "查看", link)).toEqual(["活动快开始了", "地点：线上", "", `查看：${link}`]);
  expect(withActionLink(`入口在这里：${link} 记得准时`, "查看", link)).toEqual([`入口在这里：${link} 记得准时`]);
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
  expect(withActionLink("", "查看", "https://web.test/path").join("\n")).toContain("查看：https://web.test/path");
  expect(renderEmailHtml({ subject: "s", text: "t" }, brand)).toContain("此邮件由 知了社区 发送。");
});
