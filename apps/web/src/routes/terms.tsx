import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/legal-page";

export const Route = createFileRoute("/terms")({
  component: function TermsPage() {
    return <LegalPage kind="terms" />;
  },
});
