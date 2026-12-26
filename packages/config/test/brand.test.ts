import { expect, test } from "bun:test";
import { brandFromEnv, DEFAULT_BRAND, injectBrand, parseSocialLinks, senderWithName, webManifest, withBrandDefaults } from "../src/brand";

test("an empty environment gives the neutral default brand", () => {
  expect(brandFromEnv({})).toEqual(DEFAULT_BRAND);
  expect(DEFAULT_BRAND.name).toBe("Community");
});

test("BRAND_* variables set the brand; the domain comes from WEB_URL when not given", () => {
  const b = brandFromEnv({
    BRAND_NAME: "Acme Academy",
    WEB_URL: "https://learn.example.com/",
    BRAND_COLOR: "#112233",
    BRAND_LOGO_URL: "https://cdn.example.com/logo.png",
    BRAND_SUPPORT_EMAIL: "help@example.com",
    BRAND_LEGAL_ENTITY: "示例有限公司",
    BRAND_DEFAULT_LOCALE: "en",
    BRAND_REFUND_DAYS: "7",
    BRAND_REFUND_MAX_PROGRESS_PERCENT: "20",
  });
  expect(b.name).toBe("Acme Academy");
  expect(b.shortName).toBe("Acme Academy");
  expect(b.emailFromName).toBe("Acme Academy");
  expect(b.webUrl).toBe("https://learn.example.com");
  expect(b.domain).toBe("learn.example.com");
  expect(b.faviconUrl).toBe("https://cdn.example.com/logo.png");
  expect(b.legalEntityEn).toBe("示例有限公司");
  expect(b.defaultLocale).toBe("en");
  expect(b.refund).toEqual({ days: 7, maxProgressPercent: 20 });
});

test("invalid values fall back to the defaults", () => {
  const b = brandFromEnv({ BRAND_COLOR: "blue", BRAND_LOGO_URL: "javascript:alert(1)", BRAND_REFUND_DAYS: "-3", BRAND_DEFAULT_LOCALE: "de" });
  expect(b.color).toBe(DEFAULT_BRAND.color);
  expect(b.logoUrl).toBeNull();
  expect(b.refund.days).toBe(14);
  expect(b.defaultLocale).toBe("zh-CN");
});

test("social links parse Label=url pairs", () => {
  expect(parseSocialLinks("X=https://x.com/a, Bad=ftp://x ,YouTube=https://youtube.com/@a")).toEqual([
    { label: "X", url: "https://x.com/a" },
    { label: "YouTube", url: "https://youtube.com/@a" },
  ]);
});

test("the sender name fills in a bare address and only replaces an existing one on request", () => {
  expect(senderWithName("noreply@example.com", "Acme Academy", false)).toBe("Acme Academy <noreply@example.com>");
  expect(senderWithName("Ops <noreply@example.com>", "Acme Academy", false)).toBe("Ops <noreply@example.com>");
  expect(senderWithName("Ops <noreply@example.com>", "Acme Academy", true)).toBe("Acme Academy <noreply@example.com>");
  expect(senderWithName("noreply@example.com", "A, B", true)).toBe('"A, B" <noreply@example.com>');
});

test("index.html gets the brand's title, language and escaped JSON", () => {
  const html = '<html lang="zh-CN"><head><title>Community</title>\n<!-- brand -->\n</head></html>';
  const out = injectBrand(html, { ...DEFAULT_BRAND, name: "A</script><b>", defaultLocale: "en" });
  expect(out).toContain("<title>A&lt;/script&gt;&lt;b&gt;</title>");
  expect(out).toContain('<html lang="en"');
  expect(out).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
  expect(out).not.toContain("</script><b>");
  expect(out).not.toContain("<!-- brand -->");
});

test("the manifest and partial brands", () => {
  expect(webManifest({ ...DEFAULT_BRAND, logoUrl: "https://x/l.png" }).icons).toHaveLength(1);
  expect(withBrandDefaults({ name: "X" }).refund.days).toBe(14);
  expect(withBrandDefaults(undefined)).toBe(DEFAULT_BRAND);
});

test("BRAND_DEFAULT_LOCALE accepts the five locales and their variants", () => {
  for (const [v, want] of [["zh-TW", "zh-TW"], ["zh-Hant", "zh-TW"], ["es-MX", "es"], ["fr", "fr"], ["en-GB", "en"], ["zh", "zh-CN"]] as const) expect(brandFromEnv({ BRAND_DEFAULT_LOCALE: v }).defaultLocale).toBe(want);
});
