import { Plural } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/states";
import { useBrandColor } from "@/lib/theme";
import { firstChar } from "@/lib/utils";

type About = { name: string; logoUrl: string | null; description: string | null; brandColor: string | null; memberCount: number };

/** Below this many members a count says "nobody is here", so it is not shown. */
const COUNT_FROM = 10;

/**
 * Who the visitor is about to sign in to: the community's logo, name, what it is and how many are there, in its own colour.
 * From the public About endpoint; without an answer the form stands alone.
 */
export function CommunityDoor() {
  const about = useQuery({
    queryKey: ["public", "about"],
    queryFn: async (): Promise<About | null> => {
      const res = await fetch("/api/public/about");
      return res.ok ? res.json() : null;
    },
    staleTime: 60_000,
  });
  useBrandColor(about.data?.brandColor);
  if (about.isPending) {
    return (
      <div className="flex flex-col items-center gap-3" aria-hidden>
        <Skeleton className="size-14 rounded-xl" />
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-64" />
      </div>
    );
  }
  const a = about.data;
  if (!a) return null;
  const count = a.memberCount;
  return (
    <header className="flex flex-col items-center gap-2 text-center">
      {a.logoUrl ? (
        <img src={a.logoUrl} alt="" className="size-14 rounded-xl object-cover" />
      ) : (
        <span className="flex size-14 items-center justify-center rounded-xl bg-accent text-title font-semibold text-accent-foreground" aria-hidden>
          {firstChar(a.name)}
        </span>
      )}
      <h1 className="pt-1 text-title-lg font-semibold text-balance wrap-anywhere">{a.name}</h1>
      {a.description && <p className="line-clamp-2 text-body text-muted-foreground wrap-anywhere">{a.description}</p>}
      {count >= COUNT_FROM && (
        <p className="text-meta text-muted-foreground">
          <Plural value={count} one="# member" other="# members" />
        </p>
      )}
    </header>
  );
}
