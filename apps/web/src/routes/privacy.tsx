import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/legal-page";
import { legalLang, privacy } from "@/lib/legal";

export const Route = createFileRoute("/privacy")({
  validateSearch: legalLang,
  component: function PrivacyPage() {
    const { lang = "zh" } = Route.useSearch();
    return <LegalPage doc={privacy[lang]} lang={lang} page="/privacy" />;
  },
});
