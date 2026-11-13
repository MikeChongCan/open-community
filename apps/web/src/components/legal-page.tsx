import { Link } from "@tanstack/react-router";
import { LEGAL_CHROME, LEGAL_UPDATED, type LegalDoc, type LegalLang } from "@/lib/legal";

/** A public legal document (no sign-in needed), in Chinese or, with `?lang=en`, English. */
export function LegalPage({ doc, lang, page }: { doc: LegalDoc; lang: LegalLang; page: "/terms" | "/privacy" }) {
  const t = LEGAL_CHROME[lang];
  const search = lang === "en" ? { lang: "en" as const } : {};
  return (
    <article lang={lang === "en" ? "en" : "zh-CN"} className="mx-auto max-w-[680px] space-y-8 px-4 py-12 md:py-20">
      <header className="space-y-2">
        <div className="flex items-start justify-between gap-4">
          <h1 className="font-heading text-display">{doc.title}</h1>
          <Link to={page} search={lang === "en" ? {} : { lang: "en" }} className="shrink-0 pt-2 text-sm text-muted-foreground hover:underline">
            {t.other}
          </Link>
        </div>
        <p className="text-meta text-muted-foreground">
          {t.updated}
          {LEGAL_UPDATED}
        </p>
        <p className="rounded-xl border p-4 text-sm text-muted-foreground">{t.draft}</p>
      </header>
      {doc.sections.map((s) => (
        <section key={s.heading} className="space-y-3">
          <h2 className="text-h2 font-semibold">{s.heading}</h2>
          {s.paragraphs.map((p) => (
            <p key={p} className="text-body leading-relaxed">
              {p}
            </p>
          ))}
        </section>
      ))}
      <nav className="flex gap-6 border-t pt-6 text-sm">
        <Link to="/terms" search={search} className="text-muted-foreground hover:underline">
          {t.terms}
        </Link>
        <Link to="/privacy" search={search} className="text-muted-foreground hover:underline">
          {t.privacy}
        </Link>
        <Link to="/about" className="text-muted-foreground hover:underline">
          {t.about}
        </Link>
      </nav>
    </article>
  );
}

/** 「继续即表示你同意《服务条款》和《隐私政策》」 under the sign-in form. */
export function LegalConsent() {
  return (
    <p className="text-center text-xs text-muted-foreground">
      继续即表示你同意
      <Link to="/terms" className="underline hover:text-foreground">
        《服务条款》
      </Link>
      和
      <Link to="/privacy" className="underline hover:text-foreground">
        《隐私政策》
      </Link>
    </p>
  );
}
