import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Award, BadgeCheck, ExternalLink, Link2 } from "lucide-react";
import { useState } from "react";
import { certificateUrl, linkedInLinks } from "@terminus/client";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/states";

export const Route = createFileRoute("/certificates/$code")({ component: CertificatePage });

type PublicCertificate = { code: string; recipientName: string; courseName: string; communityName: string; issuedAt: string };

/**
 * A certificate's public verification page (no sign-in): who completed which course, in which community, and when.
 * Holders share it: add it to their LinkedIn profile, share it in a post, or copy the link.
 */
function CertificatePage() {
  const { code } = Route.useParams();
  const [copied, setCopied] = useState(false);
  const cert = useQuery({
    queryKey: ["public-certificate", code],
    retry: false,
    queryFn: async (): Promise<PublicCertificate> => {
      const res = await fetch(`/api/public/certificates/${encodeURIComponent(code)}`);
      if (!res.ok) throw new Error("证书不存在");
      return res.json();
    },
  });
  if (cert.isError) {
    return (
      <div className="mx-auto mt-24 max-w-xl space-y-2 p-6 text-center">
        <h1 className="font-heading text-title">找不到这张证书</h1>
        <p className="text-sm text-muted-foreground">编号可能有误，或者课程已被删除。</p>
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
        <Skeleton className="h-80 rounded-2xl" />
      ) : (
        <>
          <article className="space-y-6 rounded-2xl border bg-card p-8 text-center md:p-12">
            <Award className="mx-auto size-10 text-agent" aria-hidden />
            <p className="text-sm tracking-widest text-muted-foreground">结业证书</p>
            <h1 className="font-heading text-display">{c.recipientName}</h1>
            <p className="text-body">
              完成了 <span className="font-heading text-h2">{c.courseName}</span> 的全部课程
            </p>
            <p className="text-sm text-muted-foreground">
              {c.communityName} · {issuedAt.toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" })}
            </p>
            <p className="inline-flex items-center gap-1.5 rounded-full bg-success/10 px-3 py-1 text-xs font-medium text-success">
              <BadgeCheck className="size-4" /> 已验证 · 证书编号 {c.code}
            </p>
          </article>
          <div className="flex flex-wrap justify-center gap-2">
            <a href={links.addToProfile} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90">
              <ExternalLink className="size-4" /> 添加到 LinkedIn 资料
            </a>
            <a href={links.share} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm hover:bg-muted">
              分享到 LinkedIn
            </a>
            <Button variant="outline" onClick={() => navigator.clipboard?.writeText(url).then(() => setCopied(true))}>
              <Link2 /> {copied ? "已复制链接" : "复制链接"}
            </Button>
          </div>
          <p className="text-center text-xs text-muted-foreground">这个页面公开可见，只显示姓名、课程、社区和颁发日期。</p>
        </>
      )}
    </div>
  );
}
