import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/legal-page";

/** The refund policy for paid courses: public, linked from the terms, the sign-in page and checkout. */
export const Route = createFileRoute("/refund")({
  component: function RefundPage() {
    return <LegalPage kind="refund" />;
  },
});
