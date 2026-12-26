import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Check, Layers, Users } from "lucide-react";
import { groupPriceSummary, spaceCount } from "@/components/group-sales";
import { PublicShell } from "@/components/public-shell";
import { Skeleton, QueryState, EmptyState } from "@/components/ui/states";
import { authClient } from "@/lib/api";
import { brand } from "@/lib/brand";
import { commerce, commerceKeys, isModuleMissing, publicApi, PublicApiError, publicKeys, type MemberGroup, type PublicGroup } from "@/lib/commerce";
import { useDocumentTitle } from "@/lib/page-title";

/**
 * The group catalog (`/groups`): visitors see the groups whose public sales page is on; signed-in members see every listed
 * group they can join or buy, marked when they are already in.
 */
export const Route = createFileRoute("/groups/")({ component: GroupCatalog });

const gridClass = "grid gap-5 sm:grid-cols-2 lg:grid-cols-3";

function GroupCatalog() {
  const { t } = useLingui();
  const session = authClient.useSession();
  const signedIn = !!session.data;
  const member = useQuery({ queryKey: commerceKeys.catalog, queryFn: () => commerce.catalog(), enabled: signedIn, retry: false });
  const pub = useQuery({
    queryKey: publicKeys.groups,
    queryFn: () => publicApi.groups(),
    enabled: !session.isPending && !signedIn,
    retry: (n, e) => !(e instanceof PublicApiError && e.status === 404) && n < 2,
  });
  const brandName = brand.name;
  useDocumentTitle(t`Groups | ${brandName}`);
  const query = signedIn ? member : pub;
  // Without the payment module there is nothing to list: the same as an empty catalog.
  const missing = (signedIn && member.isError && isModuleMissing(member.error)) || (!signedIn && pub.error instanceof PublicApiError && pub.error.status === 404);
  const items: (PublicGroup | MemberGroup)[] = query.data?.items ?? [];
  return (
    <PublicShell wide>
      <div className="mx-auto w-full max-w-[1120px] space-y-8 px-4 py-10 md:py-16">
        <header className="max-w-2xl space-y-2">
          <h1 className="font-heading text-title md:text-display">
            <Trans>Groups</Trans>
          </h1>
          <p className="text-body text-muted-foreground">
            <Trans>Join a group to open its spaces: some are free, others by subscription or a one-time payment.</Trans>
          </p>
        </header>
        {!query.data && !missing ? (
          <QueryState
            query={query}
            skeleton={
              <div className={gridClass}>
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-56 rounded-xl" />
                ))}
              </div>
            }
          />
        ) : items.length === 0 ? (
          <EmptyState icon={Users} title={t`No groups yet`} noAction="The header already offers sign in and courses" />
        ) : (
          <div className={gridClass}>
            {items.map((g) => (
              <GroupTile key={g.accessGroupId} group={g} />
            ))}
          </div>
        )}
      </div>
    </PublicShell>
  );
}

/** A group in the catalog: name, subtitle, how many spaces, the price (or free), and "Joined" for members. */
function GroupTile({ group: g }: { group: PublicGroup | MemberGroup }) {
  const { t } = useLingui();
  const joined = "access" in g && g.access.member;
  const price = groupPriceSummary(g, t({ message: "Free", context: "price" }));
  return (
    <Link
      to="/groups/$slug"
      params={{ slug: g.slug }}
      className="group flex flex-col gap-2 rounded-xl border bg-card p-5 transition-colors hover:border-input focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
    >
      <h2 className="font-heading text-h2 font-semibold break-words">{g.name}</h2>
      {(g.subtitle ?? g.description) && <p className="line-clamp-3 text-sm text-muted-foreground">{g.subtitle ?? g.description}</p>}
      <div className="mt-auto flex flex-wrap items-end justify-between gap-x-3 gap-y-1 pt-3">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
          {g.spaces.length > 0 && (
            <span className="inline-flex items-center gap-1">
              <Layers className="size-3.5 shrink-0" aria-hidden /> {spaceCount(g.spaces.length)}
            </span>
          )}
          {joined && (
            <span className="inline-flex items-center gap-1 font-medium text-success">
              <Check className="size-3.5 shrink-0" aria-hidden /> <Trans context="membership status">Joined</Trans>
            </span>
          )}
        </p>
        {price && <span className="ml-auto text-right text-body font-semibold tabular-nums">{price}</span>}
      </div>
    </Link>
  );
}
