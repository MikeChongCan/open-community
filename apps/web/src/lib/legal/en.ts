import type { LegalModule } from "./types";

/** English legal text (source language, alongside zh-CN). DRAFT (issue #22): not yet reviewed by a lawyer. */
export const en: LegalModule = (b) => {
  const product = b.name;
  const entity = b.legalEntityEn ?? "[Company name TBD]";
  const email = b.supportEmail ?? "[Contact email TBD]";
  const site = b.domain ? ` (${b.domain})` : "";
  const { days, maxProgressPercent: pct } = b.refund;

  return {
    draftNotice: null,
    terms: {
      title: "Terms of Service",
      sections: [
        {
          heading: "1. About these terms",
          paragraphs: [
            `${product}${site} (the "Service") is provided by ${entity} ("we", "us"). By signing up for, signing in to or using the Service, you agree to these terms, our Privacy Policy and our Refund Policy.`,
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
          heading: "5. Purchase terms",
          paragraphs: [
            "Joining the community is free. Some courses and access groups are sold separately, as a one-time purchase or a recurring subscription. An access group grants access to a set of spaces and courses, whose contents may be updated or adjusted over time. Some access groups are free; you can join and leave a free access group at any time. The price, billing cycle, currency and taxes are as shown on the sales page and at checkout. Stripe, our payment provider, processes payments.",
            "One-time purchase: each one-time purchase is for one course or one access group, which is unlocked for your account as soon as the payment succeeds, with no renewal. As long as the course or access group is not withdrawn, you keep access to it, including any later updates we make to it, with nothing more to pay.",
            "Subscriptions: paid subscriptions are billed monthly or yearly and renew automatically at the shown price until you cancel. You can cancel at any time in the billing portal from your purchases page. After you cancel, your access continues until the end of the current paid period. If a renewal payment fails, your access continues during a grace period (7 days by default) while Stripe retries the payment; if payment still does not succeed when the grace period ends, your access ends.",
            "Withdrawn courses: if we decide to withdraw a course that has been sold, we will email its students at least 30 days in advance, and you can keep studying during that time. If the course is withdrawn within 12 months of your one-time purchase, you can ask for a full refund; after 12 months we give notice only, without a refund.",
            "A purchase or subscription gives you, personally, the right to access the course or access group. Do not transfer, resell or share your account, and do not record, download, copy or distribute paid content. If you break these rules, we may remove your access without a refund.",
            "Prices may change. A change does not affect one-time purchases you have already made or the current paid period of an active subscription.",
            "Refunds follow our Refund Policy (the /refund page on this site).",
          ],
        },
        {
          heading: "6. Changes to the Service and termination",
          paragraphs: [
            "Features may change, and data may be lost because of failures, so keep your own copy of anything important.",
            "You can stop using the Service at any time and delete your account in the app or on the web (Settings). Deleting your account also ends your access to the courses you bought. It also cancels your paid subscriptions at once; the period already paid is not refunded.",
          ],
        },
        {
          heading: "7. Limitation of liability",
          paragraphs: [
            "To the extent permitted by law, the Service is provided as is. We are not responsible for interactions between members, for content that members post, or for losses caused by events beyond our reasonable control. Nothing in these terms limits your statutory consumer rights.",
          ],
        },
        {
          heading: "8. Updates to these terms",
          paragraphs: ["We may update these terms. We will give notice in the Service before a material change takes effect. If you keep using the Service after an update, you accept the new terms."],
        },
        {
          heading: "9. Contact us",
          paragraphs: [`If you have questions about these terms, contact ${email}.`],
        },
      ],
    },
    privacy: {
      title: "Privacy Policy",
      sections: [
        {
          heading: "1. Information we collect",
          paragraphs: [
            `This policy explains how ${entity} handles your personal information when providing ${product}.`,
            "Account information: your email address, name, avatar, bio and any other profile details you add.",
            "Content you post: posts, comments, direct messages, uploaded images and files, event registrations and course progress.",
            "Purchases: the courses you buy, the amount and the time of payment. The payment provider handles your card details; we never see or store your card number.",
            "Live rooms: when you turn on your camera or microphone, your video and audio are sent in real time to the other people in the room.",
            "Device information: to send you push notifications, we store your device's push token.",
            "Logs: for security and troubleshooting, our servers record access logs such as IP addresses and request times.",
          ],
        },
        {
          heading: "2. How we use it",
          paragraphs: [
            "To provide and improve the Service: showing your profile and content, unlocking courses you buy, handling refunds, sending sign-in codes and notification emails, sending push reminders, and preventing abuse.",
            "We do not sell your personal information, and we do not use it for advertising.",
          ],
        },
        {
          heading: "3. Third-party services",
          paragraphs: [
            "To run the Service, we share the data needed with these kinds of providers: email delivery, file storage, push notifications (Apple, Google, Expo) and error monitoring.",
            "If a community turns on an AI assistant, what you send to the assistant goes to an AI model provider (for example, Anthropic) to generate a reply.",
            "If you buy paid content, our payment provider (Stripe) processes the payment. We do not store your card number.",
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
            "We keep your information while your account exists. You can edit your profile and delete what you posted in the app or on the web. Purchase records are kept for as long as the law requires.",
            `You can delete your account in the app or on the web (Settings). Your posts, comments and messages then stay, shown as from a deleted member, and purchase records are kept without your email. To export your account data, contact ${email}.`,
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
          paragraphs: [`We may update this policy and will give notice in the Service before a material change. If you have any questions, contact ${email}.`],
        },
      ],
    },
    refund: {
      title: "Refund Policy",
      sections: [
        {
          heading: "1. What this covers",
          paragraphs: [`This policy covers courses, access groups and subscriptions bought separately on ${product}; ${entity} handles refunds. Joining the community and free access groups are free, so there is nothing to refund.`],
        },
        {
          heading: "2. When you can get a refund",
          paragraphs: [
            b.refundPolicyText.en ?? `One-time purchases: within ${days} days of purchase, if you have completed less than ${pct}% of the course's lessons, you can ask for a full refund, no reason needed.`,
            "You can also ask for a refund outside that window if you were charged twice, if a technical problem on our side keeps you from the course or access group and we cannot fix it within a reasonable time, or if a course you bought with a one-time purchase is withdrawn within 12 months of your purchase (see the purchase terms in our Terms of Service).",
            `Subscriptions: cancelling a subscription stops future renewals; the current paid period is not refunded except where required by law or at our discretion (contact ${email}). Access from a subscription ends when the subscription ends (cancelled, or unpaid after the grace period). If a refund or payment dispute leads to the subscription being cancelled, access ends at that point.`,
            "If we removed your access because you broke our Terms of Service (for example, by sharing your account or distributing paid content), there is no refund.",
          ],
        },
        {
          heading: "3. How to ask",
          paragraphs: [`Email ${email} with the email address you bought with, the name of the course, access group or subscription, and the date of payment (or your Stripe receipt). We reply within 5 business days.`],
        },
        {
          heading: "4. How refunds are paid",
          paragraphs: [
            "Refunds go back to the payment method you used. How long they take to arrive depends on your bank or card issuer, usually 5 to 10 business days.",
            "Once a refund is made, the access it paid for ends. Your course progress stays on your account, but you can no longer view the paid content.",
          ],
        },
        {
          heading: "5. Other",
          paragraphs: ["This policy does not affect your statutory consumer rights. We may update this policy; an update does not affect refund requests made before it."],
        },
      ],
    },
  };
};
