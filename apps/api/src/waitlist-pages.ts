import { createHash } from "node:crypto";
import type { Brand } from "@terminus/config/brand";
import { pageBrandTokens, WAITLIST_FOUND_VIA, WAITLIST_REFERRAL_BOOST, type WaitlistFoundVia } from "@terminus/contract";
import type { WaitlistSurvey, waitlistByToken } from "@terminus/core";
import type { Locale } from "@terminus/i18n";
import { translate } from "@terminus/i18n/server";

/** The waitlist's own pages load nothing from elsewhere and, but for the welcome page's one script, run none. */
export const WAITLIST_PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https: data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

/**
 * Reports the browser's time zone, which no request header carries. Here rather than on the landing page, whose HTML is
 * the admins' own and so may run no script at all.
 */
const TIMEZONE_SCRIPT = `navigator.sendBeacon(location.pathname,new URLSearchParams({step:"timezone",timezone:Intl.DateTimeFormat().resolvedOptions().timeZone||""}))`;
export const WAITLIST_WELCOME_CSP = `${WAITLIST_PAGE_CSP}; script-src 'sha256-${createHash("sha256").update(TIMEZONE_SCRIPT).digest("base64")}'; connect-src 'self'`;

const CHALLENGE_SCRIPT = `function onHuman(){document.getElementById("join").submit()}`;
export const WAITLIST_CHALLENGE_CSP = `${WAITLIST_PAGE_CSP}; script-src https://challenges.cloudflare.com 'sha256-${createHash("sha256").update(CHALLENGE_SCRIPT).digest("base64")}'; frame-src https://challenges.cloudflare.com; connect-src 'self'`;

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

type Found = NonNullable<Awaited<ReturnType<typeof waitlistByToken>>>;

/**
 * The page the confirmation link opens (server-rendered, works without JavaScript): a button to confirm while the entry is
 * pending (a POST, so link scanners do not confirm), then the place in line, the personal share link and the referrals;
 * an invited, joined or removed entry is told where it stands. Null `found`: the link is not valid. Once the site is open
 * (`open`) a confirmed person is sent to sign up; a pending one can still confirm (their newsletter opt-in counts then).
 */
export function waitlistStatusPage(input: { brand: Brand; locale: Locale; found: Found | null; actionPath: string; siteBase: string; open: boolean }) {
  const { brand, locale, found } = input;
  const t = (descriptor: Parameters<typeof translate>[1], values?: Record<string, unknown>) => escapeHtml(translate(locale, descriptor, values));
  const community = found?.community || brand.name;
  let heading: string;
  let body: string;
  if (!found) {
    heading = t(/* i18n */ { id: "This link isn't valid", comment: "Waitlist confirmation page" });
    body = `<p>${t(/* i18n */ { id: "It may be from an older email or more than a week old. Join the waitlist again to get a new link." })}</p>`;
  } else if (found.entry.status === "pending") {
    heading = t(/* i18n */ { id: "Confirm your spot", comment: "Waitlist confirmation page" });
    body = `<p>${t(/* i18n */ { id: "Confirm {email} to get your place on the {community} waitlist." }, { email: found.entry.email, community })}</p>
<form method="post" action="${escapeHtml(input.actionPath)}"><button type="submit">${t(/* i18n */ { id: "Confirm my spot", comment: "Waitlist confirmation page button" })}</button></form>`;
  } else if (found.entry.status === "confirmed" && input.open) {
    heading = t(/* i18n */ { id: "Sign-ups are open", comment: "Waitlist status page once the site has opened" });
    body = `<p>${t(/* i18n */ { id: "No need to wait any longer: sign up for {community} with {email}." }, { community, email: found.entry.email })}</p>
<p><a href="/login?mode=signUp">${t(/* i18n */ { id: "Join now" })}</a></p>`;
  } else if (found.entry.status === "confirmed") {
    const { position, waiting, referrals, referralCode } = found.standing;
    const share = `${input.siteBase}/?ref=${encodeURIComponent(referralCode)}`;
    heading = t(/* i18n */ { id: "You're on the list!", comment: "Waitlist status page" });
    body = `<p class="big">${t(/* i18n */ { id: "#{position} of {waiting}", comment: "Place in the waitlist line, e.g. #12 of 340" }, { position: position ?? waiting, waiting })}</p>
<p>${t(/* i18n */ { id: "We'll email you when it's your turn to join {community}." }, { community })}</p>
<h2>${t(/* i18n */ { id: "Move up the line", comment: "Waitlist status page" })}</h2>
<p>${t(/* i18n */ { id: "Share your link: every friend who joins and confirms moves you up {places} places." }, { places: WAITLIST_REFERRAL_BOOST })}</p>
<input readonly value="${escapeHtml(share)}" aria-label="${t(/* i18n */ { id: "Your share link" })}">
<p class="muted">${t(/* i18n */ { id: "{count, plural, =0 {No friends have joined through your link yet.} one {# friend joined through your link.} other {# friends joined through your link.}}" }, { count: referrals })}</p>`;
  } else if (found.entry.status === "invited") {
    heading = t(/* i18n */ { id: "You're invited!", comment: "Waitlist status page" });
    body = `<p>${t(/* i18n */ { id: "Your invitation to {community} is in your inbox. Sign up with {email} to join." }, { community, email: found.entry.email })}</p>`;
  } else if (found.entry.status === "joined") {
    heading = t(/* i18n */ { id: "You've joined", comment: "Waitlist status page" });
    body = `<p><a href="/login">${t(/* i18n */ { id: "Sign in to {community}" }, { community })}</a></p>`;
  } else {
    heading = t(/* i18n */ { id: "This link isn't valid", comment: "Waitlist confirmation page" });
    body = `<p>${t(/* i18n */ { id: "This waitlist entry is no longer active." })}</p>`;
  }
  const { primary, primaryForeground } = pageBrandTokens(brand.color);
  const logo = brand.logoUrl ? `<img src="${escapeHtml(brand.logoUrl)}" alt="" width="32" height="32">` : "";
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${heading} | ${escapeHtml(community)}</title>
<style>
body{margin:0;background:#f6f4f1;color:#1f1d1a;font-family:system-ui,-apple-system,"Segoe UI",Roboto,"PingFang SC","Noto Sans SC",sans-serif;line-height:1.6}
main{box-sizing:border-box;max-width:32rem;margin:10vh auto;padding:2rem;background:#fff;border-radius:1rem;border-top:4px solid ${primary}}
header{display:flex;align-items:center;gap:.625rem;font-weight:600}header img{border-radius:.375rem}
h1{font-size:1.5rem;margin:1.25rem 0 .5rem}h2{font-size:1.0625rem;margin:1.5rem 0 .25rem}
.big{font-size:2.25rem;font-weight:700;margin:.25rem 0}.muted{color:#6b6560;font-size:.875rem}
button{height:2.75rem;padding:0 1.25rem;border:0;border-radius:.625rem;background:${primary};color:${primaryForeground};font:inherit;font-weight:600;cursor:pointer}
input{box-sizing:border-box;width:100%;height:2.75rem;padding:0 .75rem;border:1px solid #d6d3ce;border-radius:.625rem;font:inherit}
a{color:${primary}}
</style>
</head>
<body>
<main>
<header>${logo}<span>${escapeHtml(community)}</span></header>
<h1>${heading}</h1>
${body}
</main>
</body>
</html>
`;
}

/**
 * Cloudflare Turnstile between the landing page's form and the waitlist: it carries the posted fields and posts them
 * again with the widget's token, by itself unless Cloudflare wants a click. After a failed check it stops, so a wrong
 * key cannot loop.
 */
export function waitlistChallengePage(input: { brand: Brand; locale: Locale; siteKey: string; actionPath: string; fields: [string, string][]; failed: boolean }) {
  const { brand, locale } = input;
  const t = (descriptor: Parameters<typeof translate>[1]) => escapeHtml(translate(locale, descriptor));
  const heading = t(/* i18n */ { id: "One moment", comment: "Page that checks a person is not a bot before they join the waitlist" });
  const { primary } = pageBrandTokens(brand.color);
  const hidden = input.fields.map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`).join("");
  const body = input.failed
    ? `<p role="alert">${t(/* i18n */ { id: "We could not check that you are human. Go back and try again." })}</p>
<p><a href="/">${t(/* i18n */ { id: "Back to the home page", comment: "Waitlist questions finished" })}</a></p>`
    : `<p>${t(/* i18n */ { id: "Checking that you are human. This takes a few seconds." })}</p>
<form id="join" method="post" action="${escapeHtml(input.actionPath)}">${hidden}<div class="cf-turnstile" data-sitekey="${escapeHtml(input.siteKey)}" data-callback="onHuman" data-language="${locale.toLowerCase()}"></div></form>
<noscript><p>${t(/* i18n */ { id: "Turn on JavaScript to join the waitlist." })}</p></noscript>
<script>${CHALLENGE_SCRIPT}</script>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`;
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${heading} | ${escapeHtml(brand.name)}</title>
<style>
body{margin:0;background:#fff;color:#1f1d1a;font-family:system-ui,-apple-system,"Segoe UI",Roboto,"PingFang SC","Noto Sans SC",sans-serif;line-height:1.6}
main{box-sizing:border-box;max-width:32rem;margin:10vh auto;padding:0 1.25rem}
header{font-weight:700}h1{font-size:1.5rem;margin:1.25rem 0 .5rem}a{color:${primary}}
</style>
</head>
<body>
<main>
<header>${escapeHtml(brand.name)}</header>
<h1>${heading}</h1>
${body}
</main>
</body>
</html>
`;
}

const FOUND_VIA_LABEL: Record<WaitlistFoundVia, Parameters<typeof translate>[1]> = {
  xiaohongshu: /* i18n */ { id: "Xiaohongshu", comment: "Where someone heard about the community" },
  wechat: /* i18n */ { id: "WeChat", comment: "Where someone heard about the community" },
  douyin: /* i18n */ { id: "Douyin", comment: "Where someone heard about the community" },
  bilibili: /* i18n */ { id: "Bilibili", comment: "Where someone heard about the community" },
  zhihu: /* i18n */ { id: "Zhihu", comment: "Where someone heard about the community" },
  weibo: /* i18n */ { id: "Weibo", comment: "Where someone heard about the community" },
  youtube: /* i18n */ { id: "YouTube", comment: "Where someone heard about the community" },
  x: /* i18n */ { id: "X", comment: "The social network, where someone heard about the community" },
  linkedin: /* i18n */ { id: "LinkedIn", comment: "Where someone heard about the community" },
  instagram: /* i18n */ { id: "Instagram", comment: "Where someone heard about the community" },
  tiktok: /* i18n */ { id: "TikTok", comment: "Where someone heard about the community" },
  reddit: /* i18n */ { id: "Reddit", comment: "Where someone heard about the community" },
  chatgpt: /* i18n */ { id: "ChatGPT", comment: "Where someone heard about the community" },
  claude: /* i18n */ { id: "Claude", comment: "Where someone heard about the community" },
  gemini: /* i18n */ { id: "Gemini", comment: "Where someone heard about the community" },
  perplexity: /* i18n */ { id: "Perplexity", comment: "Where someone heard about the community" },
  deepseek: /* i18n */ { id: "DeepSeek", comment: "Where someone heard about the community" },
  doubao: /* i18n */ { id: "Doubao", comment: "Where someone heard about the community" },
  kimi: /* i18n */ { id: "Kimi", comment: "Where someone heard about the community" },
  google: /* i18n */ { id: "Google", comment: "Where someone heard about the community" },
  baidu: /* i18n */ { id: "Baidu", comment: "Where someone heard about the community" },
  friend: /* i18n */ { id: "A friend", comment: "Where someone heard about the community" },
  other: /* i18n */ { id: "Other", comment: "Where someone heard about the community" },
};

const GROUP_LABEL = {
  social: /* i18n */ { id: "Social", comment: "Waitlist question group: social networks" },
  ai: /* i18n */ { id: "AI assistants", comment: "Waitlist question group" },
  search: /* i18n */ { id: "Search", comment: "Waitlist question group: search engines" },
  other: /* i18n */ { id: "Other", comment: "Waitlist question group" },
} as const;

/** Outside zh-CN and zh-TW, international networks are listed before the Chinese ones. */
const INTERNATIONAL_SOCIAL = ["youtube", "x", "linkedin", "instagram", "tiktok", "reddit"];

/**
 * The two questions after a waitlist sign-up (server-rendered, works without JavaScript). Step 1 also says to confirm by email,
 * without claiming this particular address was new or that a message was certainly sent. The page never shows the address.
 */
export function waitlistWelcomePage(input: {
  brand: Brand;
  locale: Locale;
  survey: WaitlistSurvey;
  step: "source" | "goal" | "done";
  actionPath: string;
  error: "choose" | "other" | null;
  /** What was just posted, when it was rejected, so the field stays visible. */
  attempt?: { foundVia?: string; foundViaOther?: string };
}) {
  const { brand, locale, survey, step } = input;
  const t = (descriptor: Parameters<typeof translate>[1], values?: Record<string, unknown>) => escapeHtml(translate(locale, descriptor, values));
  const community = brand.name;
  const tokens = pageBrandTokens(brand.color);
  const logo = brand.logoUrl ? `<img src="${escapeHtml(brand.logoUrl)}" alt="" width="32" height="32">` : "";
  const path = escapeHtml(input.actionPath);
  const zh = locale === "zh-CN" || locale === "zh-TW";
  const chosen = input.error === "other" ? "other" : survey.foundVia;
  const otherText = input.error === "other" ? (input.attempt?.foundViaOther ?? "") : (survey.foundViaOther ?? "");
  const chips = (values: readonly string[]) =>
    values
      .map((value) => {
        const checked = value === chosen ? " checked" : "";
        return `<label class="chip"><input type="radio" name="foundVia" value="${escapeHtml(value)}"${checked}>${t(FOUND_VIA_LABEL[value as WaitlistFoundVia])}</label>`;
      })
      .join("");
  const groups = WAITLIST_FOUND_VIA.map((group) => {
    const values = group.group === "social" && !zh ? [...INTERNATIONAL_SOCIAL.filter((v) => (group.values as readonly string[]).includes(v)), ...group.values.filter((v) => !INTERNATIONAL_SOCIAL.includes(v))] : group.values;
    return `<fieldset class="grp"><legend>${t(GROUP_LABEL[group.group])}</legend><div class="chips">${chips(values)}</div></fieldset>`;
  }).join("");
  const chooseError = input.error === "choose" ? `<p class="error" role="alert">${t(/* i18n */ { id: "Choose one, or skip", comment: "Waitlist question: nothing was selected" })}</p>` : "";
  const otherError = input.error === "other" ? `<p class="error" id="other-error" role="alert">${t(/* i18n */ { id: "Please tell us where you heard about us.", comment: "Waitlist question: Other was chosen with no note" })}</p>` : "";
  const notice = `<div class="notice"><p class="lead">${t(/* i18n */ { id: "One more step: confirm your email", comment: "Waitlist welcome page" })}</p>
<p class="muted">${t(/* i18n */ { id: "If this address needs confirming, we sent you a link. Check your inbox.", comment: "Waitlist welcome page. Does not say whether the address is new." })}</p></div>`;
  const source = `<h1>${t(/* i18n */ { id: "How did you hear about us?", comment: "Waitlist question" })}</h1>
<form method="post" action="${path}">
<input type="hidden" name="step" value="source">
<fieldset class="src">${groups}
<div class="spec"><label class="flabel" for="found-via-other">${t(/* i18n */ { id: "Tell us where", comment: "Waitlist question: note when Other is chosen" })}</label>
<input class="input" id="found-via-other" name="foundViaOther" maxlength="100" value="${escapeHtml(otherText)}"${input.error === "other" ? ' aria-invalid="true" aria-describedby="other-error"' : ""} placeholder="${t(/* i18n */ { id: "Where did you hear about us?", comment: "Placeholder for the Other note" })}">${otherError}</div>
</fieldset>
${chooseError}
<div class="actions"><span class="sp"></span><a class="btn btn-ghost" href="${path}?step=goal">${t(/* i18n */ { id: "Skip", comment: "Waitlist question: go on without answering" })}</a><button class="btn btn-primary" type="submit">${t(/* i18n */ { id: "Next", comment: "Waitlist question: save and continue" })}</button></div>
</form>`;
  const goal = `<div class="prog"><span>${t(/* i18n */ { id: "{step} of {total}", comment: "Waitlist question progress" }, { step: 2, total: 2 })}</span><span class="bar" aria-hidden="true"><i style="width:100%"></i></span></div>
<h1>${t(/* i18n */ { id: "What do you want to achieve?", comment: "Waitlist question" })}</h1>
<form method="post" action="${path}">
<input type="hidden" name="step" value="goal">
<label class="flabel" for="goal">${t(/* i18n */ { id: "Your goal", comment: "Waitlist question field" })}</label>
<textarea class="ta" id="goal" name="goal" maxlength="500" rows="5" placeholder="${t(/* i18n */ { id: "For example: get my team to use AI in daily work", comment: "Waitlist goal placeholder" })}">${escapeHtml(survey.goal ?? "")}</textarea>
<div class="actions"><a class="btn btn-ghost" href="${path}">${t(/* i18n */ { id: "Back", comment: "Waitlist question: previous step" })}</a><span class="sp"></span><a class="btn btn-ghost" href="${path}?step=done">${t(/* i18n */ { id: "Skip", comment: "Waitlist question: go on without answering" })}</a><button class="btn btn-primary" type="submit">${t(/* i18n */ { id: "Done", comment: "Waitlist question: save the goal" })}</button></div>
</form>`;
  const done = `<h1>${t(/* i18n */ { id: "Thanks", comment: "Waitlist questions finished" })}</h1>
<p class="muted">${t(/* i18n */ { id: "Remember to open the link in the confirmation email. That is what finishes joining.", comment: "Waitlist questions finished" })}</p>
<div class="actions"><a class="btn btn-primary" href="/">${t(/* i18n */ { id: "Back to the home page", comment: "Waitlist questions finished" })}</a></div>`;
  const progress = step === "source" ? `<div class="prog"><span>${t(/* i18n */ { id: "{step} of {total}", comment: "Waitlist question progress" }, { step: 1, total: 2 })}</span><span class="bar" aria-hidden="true"><i style="width:50%"></i></span></div>` : "";
  const body = step === "goal" ? goal : step === "done" ? done : `${notice}${progress}${source}`;
  const heading = step === "goal" ? t(/* i18n */ { id: "What do you want to achieve?", comment: "Waitlist question" }) : step === "done" ? t(/* i18n */ { id: "Thanks", comment: "Waitlist questions finished" }) : t(/* i18n */ { id: "How did you hear about us?", comment: "Waitlist question" });
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${heading} | ${escapeHtml(community)}</title>
<style>
:root{color-scheme:light;--brand:${tokens.primary};--on-brand:${tokens.primaryForeground};--brand-tint:${tokens.accent};--brand-ink:${tokens.accentForeground};--ink:#1f1d1a;--muted:#57534e;--line:#e2e4ea;--line-strong:#8a8f9c;--surface:#f4f5f8}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:#fff;color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Noto Sans SC",sans-serif;font-size:1rem;line-height:1.65}
h1,p{margin:0}
a{color:var(--brand)}
:focus-visible{outline:2px solid var(--brand);outline-offset:2px}
.shell{max-width:640px;margin:0 auto;padding:0 20px}
header{border-bottom:1px solid var(--line)}
.head{display:flex;align-items:center;gap:12px;min-height:68px;font-weight:700;font-size:1.0625rem}
header img{width:32px;height:32px;border-radius:6px}
main{padding:32px 0 64px}
.prog{display:flex;align-items:center;gap:14px;margin-bottom:26px;font-size:.8125rem;color:var(--muted);font-variant-numeric:tabular-nums}
.bar{flex:1 1 auto;max-width:200px;height:2px;background:var(--line)}
.bar i{display:block;height:100%;background:var(--brand)}
h1{font-size:clamp(1.625rem,4.4vw,2.25rem);line-height:1.3;font-weight:700}
.notice{margin-bottom:36px;padding:14px 16px;border-radius:8px;background:var(--brand-tint)}
.lead{font-size:1.0625rem;font-weight:600}
.notice .muted{margin-top:2px;font-size:.9375rem;line-height:1.6}
.muted{color:var(--muted);font-size:1.0625rem;line-height:1.7;margin-top:8px}
.src,.grp{border:0;margin:26px 0 0;padding:0;min-width:0}
.src{margin-top:20px}
.grp legend,.flabel{padding:0;font-size:.875rem;color:var(--muted);margin-bottom:10px}
.flabel{display:flex;align-items:center;min-height:44px}
.chips{display:flex;flex-wrap:wrap;gap:8px}
.chip{position:relative;display:inline-flex;align-items:center;min-height:44px;padding:0 14px;border:1px solid var(--line-strong);border-radius:6px;background:#fff;font-size:.9375rem;line-height:1.2;cursor:pointer}
.chip input{position:absolute;width:1px;height:1px;margin:0;opacity:0}
.chip:has(input:checked){border-color:var(--brand);color:var(--brand-ink);background:var(--brand-tint)}
.chip:has(input:focus-visible){outline:2px solid var(--brand);outline-offset:2px}
.spec{display:none;margin-top:14px;max-width:420px}
form:has(input[value="other"]:checked) .spec{display:block}
.input,.ta{width:100%;border:1px solid var(--line-strong);border-radius:8px;background:#fff;color:var(--ink);font:inherit;font-size:1rem}
.input{min-height:44px;padding:12px 14px}
.ta{min-height:150px;padding:14px;line-height:1.6;resize:vertical}
.input::placeholder,.ta::placeholder{color:#79736b}
.input:focus-visible,.ta:focus-visible{outline:2px solid var(--brand);outline-offset:1px;border-color:var(--brand)}
.input[aria-invalid="true"]{border-color:#b42318}
.error{font-size:.875rem;color:#b42318;margin-top:8px}
.actions{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin-top:36px}
.sp{flex:1 1 auto}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 20px;border:1px solid transparent;border-radius:8px;font-size:1rem;font-weight:600;line-height:1;cursor:pointer;text-decoration:none}
.btn-primary{background:var(--brand);color:var(--on-brand)}
.btn-ghost{background:transparent;border-color:var(--line-strong);color:var(--ink)}
@media (hover:hover){
  .chip:hover,.btn-ghost:hover{border-color:var(--brand);color:var(--brand-ink);background:var(--brand-tint)}
  .btn-primary:hover{background:var(--brand-ink);color:var(--on-brand)}
  .input:hover,.ta:hover{border-color:var(--brand)}
}
@media (max-width:359px){.shell{padding:0 16px}.actions .btn{flex:1 1 auto}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{transition:none!important;animation:none!important}}
</style>
</head>
<body>
<header><div class="shell head">${logo}<span>${escapeHtml(community)}</span></div></header>
<main><div class="shell">${body}</div></main>
${step === "source" ? `<script>${TIMEZONE_SCRIPT}</script>\n` : ""}</body>
</html>
`;
}
