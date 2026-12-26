import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { courseGridClass, PublicCourseGrid } from "@/components/public-courses";
import { PublicShell } from "@/components/public-shell";
import { Skeleton, QueryState, EmptyState } from "@/components/ui/states";
import { publicApi, publicKeys } from "@/lib/commerce";
import { brand } from "@/lib/brand";
import { useDocumentTitle } from "@/lib/page-title";
import { BookOpen } from "lucide-react";

/** The public course catalog (no sign-in): every course whose sales page is on. The API also serves its SEO meta. */
export const Route = createFileRoute("/learn/")({ component: Catalog });

function Catalog() {
  const { t } = useLingui();
  const courses = useQuery({ queryKey: publicKeys.courses, queryFn: publicApi.courses });
  const brandName = brand.name;
  useDocumentTitle(t`Courses | ${brandName}`);
  return (
    <PublicShell wide>
      <div className="mx-auto w-full max-w-[1120px] space-y-8 px-4 py-10 md:py-16">
        <header className="max-w-2xl space-y-2">
          <h1 className="font-heading text-title md:text-display">
            <Trans>Courses</Trans>
          </h1>
          <p className="text-body text-muted-foreground">
            <Trans>Browse the outline and what you will learn before you start.</Trans>
          </p>
        </header>
        {!courses.data ? (
          <QueryState
            query={courses}
            skeleton={
              <div className={courseGridClass}>
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-80 rounded-xl" />
                ))}
              </div>
            }
          />
        ) : courses.data.items.length === 0 ? (
          <EmptyState icon={BookOpen} title={t`No public courses yet`} noAction="The header already offers sign in and courses" />
        ) : (
          <PublicCourseGrid courses={courses.data.items} />
        )}
      </div>
    </PublicShell>
  );
}
