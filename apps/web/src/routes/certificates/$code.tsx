import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Award, BadgeCheck, ExternalLink, Link2 } from "lucide-react";
import { useState } from "react";
import { certificateUrl, formatDate, linkedInLinks } from "@terminus/client";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton, QueryState } from "@/components/ui/states";

export const Route = createFileRoute("/certificates/$code")({ component: CertificatePage });

type PublicCertificate = { code: string; recipientName: string; courseName: string; communityName: string; issuedAt: string };

/**
 * A certificate's public verification page (no sign-in): who completed which course, in which community, and when.
 * Holders share it: add it to their LinkedIn profile, share it in a post, or copy the link.
 */
function CertificatePage() {
  const { code } = Route.useParams();
  const { t } = useLingui();
  const [copied, setCopied] = useState(false);
  const cert = useQuery({
    queryKey: ["public-certificate", code],
    retry: false,
    queryFn: async (): Promise<PublicCertificate> => {
      const res = await fetch(`/api/public/certificates/${encodeURIComponent(code)}`);
      if (!res.ok) throw Object.assign(new Error(t`Certificate not found`), { status: res.status });
      return res.json();
    },
  });
  if ((cert.error as { status?: number } | null)?.status === 404) {
    return (
      <div className="mx-auto mt-24 max-w-xl space-y-2 p-6 text-center">
        <h1 className="font-heading text-title">
          <Trans>We couldn't find this certificate</Trans>
        </h1>
        <p className="text-sm text-muted-foreground">
          <Trans>The number may be wrong, or the course was deleted.</Trans>
        </p>
      </div>
    );
  }
  const c = cert.data;
  const url = certificateUrl(window.location.origin, code);
  const issuedAt = c ? new Date(c.issuedAt) : null;
  const links = c && issuedAt ? linkedInLinks({ ...c, issuedAt }, url) : null;
  return (
    <div className="mx-auto max-w-[680px] space-y-6 px-4 py-12 md:py-20">
      {!c || !issuedAt || !links ? (
        <QueryState query={cert} skeleton={<Skeleton className="h-80 rounded-xl" />} />
      ) : (
        <>
          <article className="space-y-6 rounded-xl border bg-card p-8 text-center md:p-12">
            <Award className="mx-auto size-10 text-primary" aria-hidden />
            <p className="text-sm tracking-widest text-muted-foreground">
              <Trans>Certificate of completion</Trans>
            </p>
            <h1 className="font-heading text-display break-words">{c.recipientName}</h1>
            <p className="text-body">
              <CompletedCourse courseName={c.courseName} />
            </p>
            <p className="text-sm text-muted-foreground">
              {c.communityName} · {formatDate(issuedAt)}
            </p>
            <p className="inline-flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-sm bg-success-surface px-2 py-1 text-xs font-medium text-success">
              <BadgeCheck className="size-4 shrink-0" /> <VerifiedCode code={c.code} />
            </p>
          </article>
          <div className="flex flex-wrap justify-center gap-2">
            <a href={links.addToProfile} target="_blank" rel="noreferrer" className={buttonVariants()}>
              <ExternalLink className="size-4 shrink-0" /> <Trans>Add to LinkedIn profile</Trans>
            </a>
            <a href={links.share} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "outline" })}>
              <Trans>Share on LinkedIn</Trans>
            </a>
            <Button variant="outline" onClick={() => navigator.clipboard?.writeText(url).then(() => setCopied(true))}>
              <Link2 /> {copied ? <Trans>Link copied</Trans> : <Trans>Copy link</Trans>}
            </Button>
          </div>
          <p className="text-center text-meta text-muted-foreground">
            <Trans>This page is public and shows only the name, course, community and date issued.</Trans>
          </p>
        </>
      )}
    </div>
  );
}

function CompletedCourse({ courseName }: { courseName: string }) {
  return (
    <Trans>
      Completed every lesson of <span className="font-heading text-h2">{courseName}</span>
    </Trans>
  );
}

function VerifiedCode({ code }: { code: string }) {
  return <Trans>Verified · Certificate number {code}</Trans>;
}
