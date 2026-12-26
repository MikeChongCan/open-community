import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULT_BRAND } from "@terminus/config/brand";
import { createDb } from "@terminus/db";
import { defineModule } from "@terminus/sdk";
import { createApp } from "../src/app";
import { modulePageMeta, offerJsonLd, offerPrice } from "../src/seo";
import { seed } from "../src/seed";

/** Server-side SEO for the public course pages (#35): head tags, JSON-LD, 404 + noindex for hidden courses, sitemap, robots. */

setDefaultTimeout(60_000);
const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const dist = mkdtempSync(path.join(tmpdir(), "terminus-seo-"));
const slug = `seo-${Date.now()}`;
const brand = { ...DEFAULT_BRAND, name: "Acme", webUrl: "https://acme.test", defaultLocale: "en" as const, description: "Acme learning" };
const fakeCommerce = defineModule({
  id: "fake-commerce",
  name: "Fake commerce",
  coursePurchase: async (_db, { courseIds }) => new Map(courseIds.map((id) => [id, { amount: 4900, currency: "usd", priceDisplay: "$49.00", purchasable: true }])),
  seo: {
    prefix: "/groups",
    pages: async () => [{ path: "/groups/pro-club" }],
    page: async ({ path: p }) =>
      p === "/groups/pro-club"
        ? {
            path: "/groups/pro-club",
            title: "Pro Club",
            description: "Members-only spaces & workshops",
            offer: {
              amount: 2900,
              currency: "usd",
              purchasable: true,
              options: [
                { interval: "month", amount: 2900, currency: "usd" },
                { interval: "year", amount: 29000, currency: "usd" },
              ],
            },
          }
        : null,
  },
});
let app: ReturnType<typeof createApp>;
let key: string;
let n = 0;
const get = (p: string, method = "GET") => app.fetch(new Request(`http://test${p}`, { method }));
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

async function call(method: string, p: string, body?: unknown) {
  const res = await app.fetch(new Request(`http://test/api/v1${p}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, json: (await res.json()) as any };
}

async function course(extra: Record<string, unknown> = {}) {
  const name = `Seo Course ${Date.now()}x${n++}`;
  const created = await call("POST", "/courses", { name, visibility: "open", access: "paid", publicSalesPage: true, subtitle: "Learn <things> & more", ...extra });
  expect(created.status).toBe(200);
  const section = await call("POST", `/courses/${created.json.id}/sections`, { title: "One" });
  const lesson = await call("POST", `/course-sections/${section.json.id}/lessons`, { title: "Lesson", blocks: [{ type: "text", doc: doc("body") }] });
  await call("POST", `/courses/${created.json.id}/publish`, { lessonIds: [lesson.json.id] });
  return { name, slug: created.json.slug as string };
}

let pub: { name: string; slug: string };
let hidden: { name: string; slug: string };
let secret: { name: string; slug: string };

beforeAll(async () => {
  writeFileSync(path.join(dist, "index.html"), `<!doctype html><html lang="zh-CN"><head><title>Community</title><!-- brand --></head><body><div id=root></div></body></html>`);
  const s = await seed(db, slug);
  app = createApp(db, [fakeCommerce], { webDist: dist, communitySlug: slug, brand });
  key = s.keys.admin;
  pub = await course();
  hidden = await course({ publicSalesPage: false });
  secret = await course({ visibility: "secret" });
});
afterAll(async () => {
  rmSync(dist, { recursive: true, force: true });
  await db.$client.end();
});

test("a public course page has its own title, Open Graph, Twitter, canonical and Course + Offer JSON-LD", async () => {
  const res = await get(`/learn/${pub.slug}`);
  expect(res.status).toBe(200);
  const html = await res.text();
  expect(html).toContain(`<title>${pub.name} | Acme</title>`);
  expect(html).toContain(`<meta property="og:title" content="${pub.name} | Acme" />`);
  expect(html).toContain(`<link rel="canonical" href="https://acme.test/learn/${pub.slug}" />`);
  expect(html).toContain(`<meta name="twitter:card" content="summary" />`);
  expect(html).toContain(`content="Learn &lt;things&gt; &amp; more"`);
  expect(html.match(/name="description"/g)?.length).toBe(1);
  expect(html).not.toContain("noindex");
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)![1]!);
  expect(ld).toMatchObject({ "@type": "Course", name: pub.name, url: `https://acme.test/learn/${pub.slug}`, provider: { "@type": "Organization", name: "Acme" } });
  expect(ld.offers).toEqual({ "@type": "Offer", price: "49.00", priceCurrency: "USD", availability: "https://schema.org/InStock", url: `https://acme.test/learn/${pub.slug}`, category: "Paid" });
  expect(html).toContain("\\u003cthings>");
  expect((await get(`/learn/${pub.slug}`, "HEAD")).status).toBe(200);
});

test("/learn lists the public courses as an ItemList", async () => {
  const html = await (await get("/learn")).text();
  expect(html).toContain("<title>Courses | Acme</title>");
  expect(html).toContain('"@type":"ItemList"');
  expect(html).toContain(`"url":"https://acme.test/learn/${pub.slug}"`);
  expect(html).not.toContain(hidden.name);
  expect(html).not.toContain(secret.name);
});

test("hidden, secret and unknown courses are a 404 with noindex and nothing from the course", async () => {
  for (const c of [hidden, secret, { name: "nope", slug: "no-such-course" }]) {
    const res = await get(`/learn/${c.slug}`);
    expect(res.status).toBe(404);
    const html = await res.text();
    expect(html).toContain('<meta name="robots" content="noindex" />');
    expect(html).toContain("<title>Acme</title>");
    expect(html).not.toContain(c.name);
    expect(html).not.toContain("Learn &lt;things");
  }
  expect((await get(`/learn/${hidden.slug}`, "HEAD")).status).toBe(404);
});

test("deeper course paths are noindex; other routes keep the brand page", async () => {
  const success = await get(`/learn/${pub.slug}/success`);
  expect(success.status).toBe(200);
  expect(await success.text()).toContain('content="noindex"');
  const home = await (await get("/")).text();
  expect(home).toContain("<title>Acme</title>");
  expect(home).not.toContain("noindex");
});

test("sitemap.xml and robots.txt", async () => {
  const sitemap = await get("/sitemap.xml");
  expect(sitemap.headers.get("content-type")).toBe("application/xml; charset=utf-8");
  expect(sitemap.headers.get("cache-control")).toBe("public, max-age=300");
  const xml = await sitemap.text();
  for (const u of ["/", "/learn", "/about", "/terms", "/privacy", "/refund", `/learn/${pub.slug}`]) expect(xml).toContain(`<loc>https://acme.test${u}</loc>`);
  expect(xml).not.toContain(hidden.slug);
  expect(xml).not.toContain(secret.slug);
  const robots = await get("/robots.txt");
  expect(robots.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  const txt = await robots.text();
  expect(txt).toContain("User-agent: *");
  expect(txt).toContain("Disallow: /admin");
  expect(txt).toContain("Sitemap: https://acme.test/sitemap.xml");
  // Without WEB_URL, the request origin.
  const bare = createApp(db, [], { communitySlug: slug });
  expect(await (await bare.fetch(new Request("http://origin.test/robots.txt"))).text()).toContain("Sitemap: http://origin.test/sitemap.xml");
});

test("public pages: <html lang> follows ?lang, the cookie and Accept-Language, with hreflang alternates and localized sitemap", async () => {
  const at = async (p: string, headers: Record<string, string> = {}) => (await app.fetch(new Request(`http://test${p}`, { headers }))).text();
  const course = await at(`/learn/${pub.slug}`);
  expect(course).toContain('<html lang="en"');
  for (const l of ["zh-CN", "zh-TW", "es", "fr"]) expect(course).toContain(`<link rel="alternate" hreflang="${l}" href="https://acme.test/learn/${pub.slug}?lang=${l}" />`);
  expect(course).toContain(`<link rel="alternate" hreflang="en" href="https://acme.test/learn/${pub.slug}" />`);
  expect(course).toContain(`<link rel="alternate" hreflang="x-default" href="https://acme.test/learn/${pub.slug}" />`);

  const fr = await at(`/learn/${pub.slug}?lang=fr`);
  expect(fr).toContain('<html lang="fr"');
  expect(fr).toContain(`<link rel="canonical" href="https://acme.test/learn/${pub.slug}?lang=fr" />`);
  expect(fr).toContain('<meta property="og:locale" content="fr" />');
  expect(await at("/learn", { cookie: "lang=zh-TW" })).toContain('<html lang="zh-TW"');
  expect(await at("/terms", { "accept-language": "de, es;q=0.8" })).toContain('<html lang="es"');
  expect(await at("/privacy", { "accept-language": "zh-HK" })).toContain('<html lang="zh-TW"');
  // Signed-in app pages carry the language too, without SEO tags.
  const inApp = await at("/settings", { "accept-language": "fr-CA" });
  expect(inApp).toContain('<html lang="fr"');
  expect(inApp).not.toContain("hreflang");

  const xml = await at("/sitemap.xml");
  expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
  expect(xml).toContain(`<xhtml:link rel="alternate" hreflang="es" href="https://acme.test/learn/${pub.slug}?lang=es"/>`);
  expect(xml).toContain('<xhtml:link rel="alternate" hreflang="x-default" href="https://acme.test/about"/>');
});

test("offer prices are major units; zero-decimal currencies have no fraction", () => {
  expect(offerPrice(4900, "usd")).toBe("49.00");
  expect(offerPrice(1999, "eur")).toBe("19.99");
  expect(offerPrice(5000, "jpy")).toBe("5000");
  expect(offerJsonLd({ amount: 5000, currency: "jpy", priceDisplay: "¥5,000", purchasable: false, options: [] }, "u")).toEqual({ "@type": "Offer", price: "5000", priceCurrency: "JPY", url: "u", category: "Paid" });
});

test("a subscription-only course's offer carries its billing period", () => {
  const plan = (interval: "month" | "year", amount: number) => ({ planId: `p-${interval}`, interval, amount, currency: "usd", priceDisplay: "" });
  const offer = { amount: 2900, currency: "usd", priceDisplay: "$29.00", purchasable: true, options: [plan("month", 2900), plan("year", 29000)] };
  expect(offerJsonLd(offer, "u")).toEqual({
    "@type": "Offer",
    price: "29.00",
    priceCurrency: "USD",
    availability: "https://schema.org/InStock",
    url: "u",
    category: "Subscription",
    priceSpecification: { "@type": "UnitPriceSpecification", price: "29.00", priceCurrency: "USD", billingDuration: 1, billingIncrement: 1, unitCode: "MON" },
  });
  expect(offerJsonLd({ ...offer, amount: 29000, options: [plan("year", 29000)] }, "u")).toMatchObject({ category: "Subscription", priceSpecification: { price: "290.00", unitCode: "ANN" } });
  const oneTimeFirst = { ...offer, amount: 9900, options: [{ ...plan("month", 9900), planId: null, interval: "one_time" as const }, plan("month", 2900)] };
  expect(offerJsonLd(oneTimeFirst, "u")).toEqual({ "@type": "Offer", price: "99.00", priceCurrency: "USD", availability: "https://schema.org/InStock", url: "u", category: "Paid" });
});

test("a public access group page has its own title, description, Product + Offer JSON-LD, sitemap entry, and hides non-public groups", async () => {
  const res = await get("/groups/pro-club");
  expect(res.status).toBe(200);
  const html = await res.text();
  expect(html).toContain("<title>Pro Club | Acme</title>");
  expect(html).toContain(`<meta property="og:title" content="Pro Club | Acme" />`);
  expect(html).toContain(`<meta property="og:type" content="product" />`);
  expect(html).toContain(`content="Members-only spaces &amp; workshops"`);
  expect(html).toContain(`<link rel="canonical" href="https://acme.test/groups/pro-club" />`);
  expect(html).toContain(`<link rel="alternate" hreflang="fr" href="https://acme.test/groups/pro-club?lang=fr" />`);
  expect(html).not.toContain("noindex");
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)![1]!);
  expect(ld).toMatchObject({
    "@type": "Product",
    name: "Pro Club",
    description: "Members-only spaces & workshops",
    url: "https://acme.test/groups/pro-club",
    brand: { "@type": "Organization", name: "Acme" },
  });
  expect(ld.offers).toHaveLength(2);
  expect(ld.offers[0]).toMatchObject({ "@type": "Offer", price: "29.00", priceCurrency: "USD", category: "Subscription", priceSpecification: { unitCode: "MON" } });
  expect(ld.offers[1]).toMatchObject({ "@type": "Offer", price: "290.00", priceCurrency: "USD", category: "Subscription", priceSpecification: { unitCode: "ANN" } });

  // A member-only group still opens at /groups/<slug> for its members: 200, but nothing indexed or leaked.
  const hiddenRes = await get("/groups/hidden-club");
  expect(hiddenRes.status).toBe(200);
  const hiddenHtml = await hiddenRes.text();
  expect(hiddenHtml).toContain('<meta name="robots" content="noindex" />');
  expect(hiddenHtml).toContain("<title>Acme</title>");

  const successRes = await get("/groups/pro-club/success");
  expect(successRes.status).toBe(200);
  expect(await successRes.text()).toContain('content="noindex"');

  const xml = await (await get("/sitemap.xml")).text();
  expect(xml).toContain("<loc>https://acme.test/groups/pro-club</loc>");
  expect(xml).not.toContain("hidden-club");
});

test("a module page without an offer (a free group) is a WebPage, not a Product without offers", () => {
  const meta = modulePageMeta({ path: "/groups/free-club", title: "Free club", description: "Join anytime", offer: null }, brand, "https://acme.test");
  expect(meta.type).toBe("website");
  expect(meta.jsonLd?.[0]).toMatchObject({ "@type": "WebPage", name: "Free club" });
  expect(meta.jsonLd?.[0]).not.toHaveProperty("offers");
});
