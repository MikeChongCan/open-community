import { Trans } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { formatDay } from "@terminus/client";
import { htmlLang } from "@terminus/i18n";
import { PublicShell } from "@/components/public-shell";
import { brand } from "@/lib/brand";
import { useLocale } from "@/lib/i18n";
import { LEGAL_UPDATED, useLegalContent, type LegalKind } from "@/lib/legal";
import { useDocumentTitle } from "@/lib/page-title";

/**
 * A public legal document (no sign-in needed) in the active locale, inside the public header and footer (which carry the
 * language picker and the links between the legal pages).
 */
export function LegalPage({ kind }: { kind: LegalKind }) {
  const locale = useLocale();
  const content = useLegalContent();
  const doc = content[kind];
  useDocumentTitle(`${doc.title} | ${brand.name}`);
  const updated = formatDay(LEGAL_UPDATED);
  return (
    <PublicShell>
      <article lang={htmlLang(locale)} className="mx-auto max-w-[680px] space-y-8 px-4 py-12 md:py-20">
        <header className="space-y-2">
          <h1 className="font-heading text-display break-words">{doc.title}</h1>
          <p className="text-meta text-muted-foreground">
            <Trans>Last updated: {updated}</Trans>
          </p>
          {content.draftNotice && <p className="rounded-xl border p-4 text-sm text-muted-foreground">{content.draftNotice}</p>}
          <p className="rounded-xl border p-4 text-sm text-muted-foreground">
            <Trans>Draft: this page, including the purchase terms and refund policy, has not yet been reviewed by a lawyer and may change before launch.</Trans>
          </p>
        </header>
        {doc.sections.map((s) => (
          <section key={s.heading} className="space-y-3">
            <h2 className="text-h2 font-semibold">{s.heading}</h2>
            {s.paragraphs.map((p) => (
              <p key={p} className="text-body leading-relaxed break-words">
                {p}
              </p>
            ))}
          </section>
        ))}
      </article>
    </PublicShell>
  );
}

/** "By continuing, you agree to the Terms of Service and Privacy Policy." under the sign-in form, with the refund policy for buyers. */
export function LegalConsent() {
  return (
    <p className="text-center text-meta text-muted-foreground">
      <Trans>
        By continuing, you agree to the{" "}
        <Link to="/terms" className="underline hover:text-foreground">
          Terms of Service
        </Link>{" "}
        and{" "}
        <Link to="/privacy" className="underline hover:text-foreground">
          Privacy Policy
        </Link>
        .
      </Trans>{" "}
      <Link to="/refund" className="underline hover:text-foreground">
        <Trans>Refund Policy</Trans>
      </Link>
    </p>
  );
}
