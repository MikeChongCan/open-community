import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/legal-page";
import { legalLang, terms } from "@/lib/legal";

export const Route = createFileRoute("/terms")({
  validateSearch: legalLang,
  component: function TermsPage() {
    const { lang = "zh" } = Route.useSearch();
    return <LegalPage doc={terms[lang]} lang={lang} page="/terms" />;
  },
});
