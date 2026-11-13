/**
 * Terms of service and privacy policy text, shown at /terms and /privacy (the mobile app opens these pages).
 * DRAFT for testing: the legal entity and contact email are placeholders until the owner decides (issue #22),
 * and the text has not been reviewed by a lawyer.
 */

export const LEGAL_ENTITY = "【公司名称待定】";
export const LEGAL_EMAIL = "【联系邮箱待定】";
const LEGAL_ENTITY_EN = "[Company name TBD]";
const LEGAL_EMAIL_EN = "[Contact email TBD]";
export const LEGAL_UPDATED = "2026-11-03";

export type LegalLang = "zh" | "en";
export type LegalDoc = { title: string; sections: { heading: string; paragraphs: string[] }[] };

/** `?lang=en` picks English; anything else is Chinese, the app's language. */
export const legalLang = (search: Record<string, unknown>): { lang?: "en" } => (search.lang === "en" ? { lang: "en" } : {});

export const LEGAL_CHROME = {
  zh: { updated: "更新日期：", draft: "测试版草案：公司名称、联系邮箱等内容会在正式上线前确定。", terms: "服务条款", privacy: "隐私政策", about: "关于社区", other: "English" },
  en: {
    updated: "Last updated: ",
    draft: "Beta draft: the company name, contact email and other details will be finalized before launch.",
    terms: "Terms of Service",
    privacy: "Privacy Policy",
    about: "About",
    other: "中文",
  },
} as const;

const termsZh: LegalDoc = {
  title: "服务条款",
  sections: [
    {
      heading: "1. 关于本条款",
      paragraphs: [
        `Terminus（以下简称「本服务」）由 ${LEGAL_ENTITY}（以下简称「我们」）提供。你注册、登录或使用本服务，即表示你同意本条款和《隐私政策》。`,
        "每个社区由它的管理员运营。社区可以另有社区规则，你在社区里也需要遵守这些规则。",
      ],
    },
    {
      heading: "2. 账号",
      paragraphs: [
        "你需要用真实有效的邮箱注册，并保管好自己的登录方式。用你的账号进行的操作视为你本人的操作。",
        "如果发现账号被他人使用，请尽快联系社区管理员或我们。",
      ],
    },
    {
      heading: "3. 你发布的内容",
      paragraphs: [
        "帖子、评论、私信、直播里的发言和画面等内容归你所有。为了提供本服务，你授权我们在本服务范围内存储、展示和传输这些内容。",
        "你不得发布违法、侵权、骚扰、仇恨、色情或垃圾内容，也不得冒充他人。社区管理员和我们可以删除违规内容，或限制、停用违规账号。",
      ],
    },
    {
      heading: "4. 直播",
      paragraphs: [
        "参加直播时，你的画面和声音会实时传给同一直播间的其他人。上台或开播前，请确认你同意被其他成员看到和听到。",
        "未经他人同意，不得录制或传播他人的直播画面和声音。",
      ],
    },
    {
      heading: "5. 付费内容",
      paragraphs: ["部分社区可能提供付费课程或会员。价格、退款等规则以购买页面的说明为准。"],
    },
    {
      heading: "6. 服务变更和终止",
      paragraphs: [
        "本服务目前处于测试阶段，功能可能随时调整，数据可能因故障丢失，请自行保留重要内容的备份。",
        "你可以随时停止使用本服务并申请删除账号。",
      ],
    },
    {
      heading: "7. 责任限制",
      paragraphs: ["在法律允许的范围内，本服务按现状提供。对于成员之间的互动、成员发布的内容，以及因不可抗力造成的损失，我们不承担责任。"],
    },
    {
      heading: "8. 条款更新",
      paragraphs: ["我们可能更新本条款。重大变更会在本服务内提前通知。更新后你继续使用本服务，即表示同意新条款。"],
    },
    {
      heading: "9. 联系我们",
      paragraphs: [`对本条款有疑问，请联系 ${LEGAL_EMAIL}。`],
    },
  ],
};

const privacyZh: LegalDoc = {
  title: "隐私政策",
  sections: [
    {
      heading: "1. 我们收集的信息",
      paragraphs: [
        "账号信息：邮箱、名字、头像、个人简介，以及你填写的其他资料。",
        "你发布的内容：帖子、评论、私信、上传的图片和文件、活动报名和课程进度。",
        "直播：你开启摄像头或麦克风时，画面和声音实时传给直播间里的其他人。",
        "设备信息：为了给你发推送通知，我们会保存设备的推送令牌。",
        "日志：为了安全和排查问题，服务器会记录 IP 地址、请求时间等访问日志。",
      ],
    },
    {
      heading: "2. 我们如何使用这些信息",
      paragraphs: [
        "用来提供和改进本服务：显示你的资料和内容、发送验证码和通知邮件、推送提醒、防止滥用。",
        "我们不会出售你的个人信息，也不会用它投放广告。",
      ],
    },
    {
      heading: "3. 第三方服务",
      paragraphs: [
        "为了提供本服务，我们会把必要的数据交给以下几类服务商处理：邮件发送服务、文件存储服务、推送通知服务（Apple、Google、Expo）、错误监控服务。",
        "如果社区开启了 AI 助手，你发给助手的内容会交给 AI 模型服务商（例如 Anthropic）生成回复。",
        "如果你购买付费内容，付款由支付服务商（例如 Stripe）处理，我们不保存你的银行卡号。",
      ],
    },
    {
      heading: "4. 谁能看到你的信息",
      paragraphs: [
        "社区成员能看到你的公开资料和你在社区里发布的内容。私信只有对话双方能看到。",
        "社区管理员能看到成员列表、成员资料，并处理违规举报。",
      ],
    },
    {
      heading: "5. 保存和删除",
      paragraphs: [
        "账号存在期间，我们会保存你的信息。你可以在 App 或网页里修改资料、删除自己发布的内容。",
        `如需导出或删除账号数据，请联系 ${LEGAL_EMAIL}。`,
      ],
    },
    {
      heading: "6. 安全",
      paragraphs: ["我们用加密连接传输数据，并限制内部访问权限。但没有任何系统能保证绝对安全。"],
    },
    {
      heading: "7. 未成年人",
      paragraphs: ["本服务不面向 14 岁以下的儿童。"],
    },
    {
      heading: "8. 政策更新和联系方式",
      paragraphs: [`我们可能更新本政策，重大变更会在本服务内提前通知。有任何问题，请联系 ${LEGAL_EMAIL}。`],
    },
  ],
};

const termsEn: LegalDoc = {
  title: "Terms of Service",
  sections: [
    {
      heading: "1. About these terms",
      paragraphs: [
        `Terminus (the "Service") is provided by ${LEGAL_ENTITY_EN} ("we", "us"). By signing up for, signing in to or using the Service, you agree to these terms and to our Privacy Policy.`,
        "Each community is run by its admins. A community may have its own rules, and you must follow them while you take part in it.",
      ],
    },
    {
      heading: "2. Your account",
      paragraphs: [
        "Sign up with a real email address that you control, and keep your sign-in method safe. Actions taken with your account are treated as your own.",
        "If you find that someone else is using your account, contact a community admin or us as soon as possible.",
      ],
    },
    {
      heading: "3. Your content",
      paragraphs: [
        "You own what you post: posts, comments, direct messages, and what you say and show in live rooms. To run the Service, you allow us to store, display and transmit that content within the Service.",
        "Do not post anything illegal, infringing, harassing, hateful, sexually explicit or spam, and do not impersonate others. Community admins and we may remove content that breaks these rules and may restrict or suspend accounts.",
      ],
    },
    {
      heading: "4. Live rooms",
      paragraphs: [
        "In a live room, your video and audio are sent in real time to the other people in that room. Before you go on stage or go live, make sure you agree to be seen and heard by other members.",
        "Do not record or share other people's video or audio from a live room without their consent.",
      ],
    },
    {
      heading: "5. Paid content",
      paragraphs: ["Some communities may offer paid courses or memberships. Prices, refunds and related rules are as described on the purchase page."],
    },
    {
      heading: "6. Changes to the Service and termination",
      paragraphs: [
        "The Service is in beta. Features may change at any time and data may be lost because of failures, so keep your own copy of anything important.",
        "You can stop using the Service at any time and ask us to delete your account.",
      ],
    },
    {
      heading: "7. Limitation of liability",
      paragraphs: [
        "To the extent permitted by law, the Service is provided as is. We are not responsible for interactions between members, for content that members post, or for losses caused by events beyond our reasonable control.",
      ],
    },
    {
      heading: "8. Updates to these terms",
      paragraphs: ["We may update these terms. We will give notice in the Service before a material change takes effect. If you keep using the Service after an update, you accept the new terms."],
    },
    {
      heading: "9. Contact us",
      paragraphs: [`If you have questions about these terms, contact ${LEGAL_EMAIL_EN}.`],
    },
  ],
};

const privacyEn: LegalDoc = {
  title: "Privacy Policy",
  sections: [
    {
      heading: "1. Information we collect",
      paragraphs: [
        "Account information: your email address, name, avatar, bio and any other profile details you add.",
        "Content you post: posts, comments, direct messages, uploaded images and files, event registrations and course progress.",
        "Live rooms: when you turn on your camera or microphone, your video and audio are sent in real time to the other people in the room.",
        "Device information: to send you push notifications, we store your device's push token.",
        "Logs: for security and troubleshooting, our servers record access logs such as IP addresses and request times.",
      ],
    },
    {
      heading: "2. How we use it",
      paragraphs: [
        "To provide and improve the Service: showing your profile and content, sending sign-in codes and notification emails, sending push reminders, and preventing abuse.",
        "We do not sell your personal information, and we do not use it for advertising.",
      ],
    },
    {
      heading: "3. Third-party services",
      paragraphs: [
        "To run the Service, we share the data needed with these kinds of providers: email delivery, file storage, push notifications (Apple, Google, Expo) and error monitoring.",
        "If a community turns on an AI assistant, what you send to the assistant goes to an AI model provider (for example, Anthropic) to generate a reply.",
        "If you buy paid content, a payment provider (for example, Stripe) processes the payment. We do not store your card number.",
      ],
    },
    {
      heading: "4. Who can see your information",
      paragraphs: [
        "Members of a community can see your public profile and what you post in that community. Only the two people in a direct message conversation can see it.",
        "Community admins can see the member list and member profiles, and they handle reports of rule violations.",
      ],
    },
    {
      heading: "5. Retention and deletion",
      paragraphs: [
        "We keep your information while your account exists. You can edit your profile and delete what you posted in the app or on the web.",
        `To export or delete your account data, contact ${LEGAL_EMAIL_EN}.`,
      ],
    },
    {
      heading: "6. Security",
      paragraphs: ["We send data over encrypted connections and limit internal access to it. No system can guarantee complete security."],
    },
    {
      heading: "7. Children",
      paragraphs: ["The Service is not directed to children under 14."],
    },
    {
      heading: "8. Policy updates and contact",
      paragraphs: [`We may update this policy and will give notice in the Service before a material change. If you have any questions, contact ${LEGAL_EMAIL_EN}.`],
    },
  ],
};

export const terms: Record<LegalLang, LegalDoc> = { zh: termsZh, en: termsEn };
export const privacy: Record<LegalLang, LegalDoc> = { zh: privacyZh, en: privacyEn };
