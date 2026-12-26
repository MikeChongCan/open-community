import { expect, test } from "bun:test";
import { DEFAULT_BRAND } from "@terminus/config/brand";
import { contrastRatio, pageBrandTokens } from "@terminus/contract";
import { renderEmailHtml, renderLandingPage } from "@terminus/core";
import { waitlistChallengePage, waitlistStatusPage, waitlistWelcomePage } from "../src/waitlist-pages";

/** A colour saved before brand colours were checked against the page: unreadable as text, or behind white text. */
const PALE = "#FFEE00";
const brand = { ...DEFAULT_BRAND, color: PALE };
const tokens = pageBrandTokens(PALE);

const pages = {
  status: waitlistStatusPage({ brand, locale: "en", found: null, actionPath: "/x", siteBase: "https://example.com", open: false }),
  challenge: waitlistChallengePage({ brand, locale: "en", siteKey: "k", actionPath: "/x", fields: [], failed: true }),
  welcome: waitlistWelcomePage({ brand, locale: "en", survey: { locale: "en", foundVia: null, foundViaOther: null, goal: null }, step: "source", actionPath: "/x", error: null }),
  email: renderEmailHtml({ subject: "s", text: "Hello https://example.com/a\n\nView: https://example.com/b", language: "en" }, { name: "C", color: PALE, logoUrl: null }),
  landing: renderLandingPage({
    version: { html: "{{waitlist_form}}", styles: "", title: null, description: null, ogImageUrl: null },
    brand,
    locale: "en",
    head: { base: "https://example.com", canonical: "https://example.com/", alternates: [] },
    launchMode: "waitlist",
    newsletterSignup: false,
    courses: [],
    waitlist: { source: {} },
  } as unknown as Parameters<typeof renderLandingPage>[0]),
};

test("the pale colour is darkened until it reads on a page", () => {
  expect(contrastRatio(PALE, "#FFFFFF")).toBeLessThan(2);
  expect(contrastRatio(tokens.primary, "#F5F6F7")).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(tokens.accentForeground, tokens.accent)).toBeGreaterThanOrEqual(4.5);
});

for (const [name, html] of Object.entries(pages)) {
  test(`${name}: styles use the readable tokens, never the raw brand colour`, () => {
    // The browser chrome colour (theme-color) is not behind or on text.
    const styled = html.replace(/<meta name="theme-color"[^>]*>/, "");
    expect(styled.toUpperCase()).not.toContain(PALE);
    expect(styled).toContain(tokens.primary);
  });
}
