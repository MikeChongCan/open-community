import { Popover } from "@base-ui/react/popover";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { MapPin, Plus, Search, SlidersHorizontal, Users, X } from "lucide-react";
import { useEffect, useState } from "react";
import { FILTER_OP_LABELS, flatPages, formatDate, formatNumber, pageOptions, type Client } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { AgentBadge, FollowButton, inputClass, MemberTags, RoleBadge, UnclaimedBadge } from "@/components/members";
import { Button } from "@/components/ui/button";
import { chipClass } from "@/components/ui/chip";
import { LoadMore } from "@/components/ui/load-more";
import { PageHead } from "@/components/ui/page-head";
import { EmptyState, SkeletonList, QueryState } from "@/components/ui/states";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Trans, useLingui } from "@lingui/react/macro";

export const Route = createFileRoute("/_app/members/")({ component: Directory });

type Op = keyof typeof FILTER_OP_LABELS;
type Filter = { key: string; op: Op; value: string };
const needsValue = (op: Op) => op !== "empty" && op !== "not_empty";

const chip = "inline-flex h-8 shrink-0 items-center gap-1.5 px-3 text-meta font-medium [&_svg]:size-3.5";
const fieldChip =
  "h-8 max-w-full min-w-0 rounded-lg border border-input bg-popover px-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

type Member = Awaited<ReturnType<Client["directory"]["list"]>>["items"][number];

/** A quick filter that is one value of a built-in key: on, off, and nothing else to choose. */
const QUICK = {
  online: { key: "online", op: "is", value: "online" },
  agents: { key: "kind", op: "is", value: "agent" },
} as const satisfies Record<string, Filter>;
const same = (a: Filter, b: Filter) => a.key === b.key && a.op === b.op && a.value === b.value;

/**
 * Member directory (design v0.4 §8): you come here to find someone. One row with the search and the filters (all must
 * hold), then people: face, name, what they do, and whether they are here. "Nearby" sorts by distance.
 */
function Directory() {
  const { t } = useLingui();
  const settings = useQuery(orpc.directory.settings.queryOptions());
  const [nearby, setNearby] = useState(false);
  const [q, setQ] = useState("");
  const [filters, setFilters] = useState<Filter[]>([]);
  const available = settings.data?.available ?? [];
  // Start from the admin's default filters (values left empty until the member picks one).
  useEffect(() => {
    if (!settings.data) return;
    setFilters(
      settings.data.defaultFilters.flatMap((key) => {
        const def = settings.data.available.find((a) => a.key === key);
        return def ? [{ key, op: def.ops[0]!, value: "" }] : [];
      }),
    );
  }, [settings.data]);
  const active = filters.filter((f) => !needsValue(f.op) || f.value.trim());
  const list = useInfiniteQuery({
    ...orpc.directory.list.infiniteOptions({
      input: (cursor) => ({ q: q.trim() || undefined, filters: active.map((f) => ({ key: f.key, op: f.op, value: needsValue(f.op) ? f.value.trim() : undefined })), limit: 60, cursor }),
      ...pageOptions,
      select: flatPages,
    }),
    enabled: !nearby,
  });
  // Cursor pages have no total. flatPages keeps the last page's cursor, so a number is safe only when nothing was truncated.
  const total = !nearby && list.data && list.data.nextCursor == null ? formatNumber(list.data.items.length) : null;
  const on = (quick: Filter) => filters.some((f) => same(f, quick));
  const toggle = (quick: Filter) => setFilters(on(quick) ? filters.filter((f) => !same(f, quick)) : [...filters.filter((f) => f.key !== quick.key), quick]);
  const quicks = [
    // Nearby is a list of its own that takes no filters: under it they would read as on and do nothing.
    { name: t`Online`, on: on(QUICK.online), toggle: () => toggle(QUICK.online), show: !nearby && available.some((a) => a.key === "online") },
    { name: t`Agents only`, on: on(QUICK.agents), toggle: () => toggle(QUICK.agents), show: !nearby },
    { name: t`Nearby`, on: nearby, toggle: () => setNearby(!nearby), show: true },
  ].filter((quick) => quick.show);
  const count = nearby ? 1 : active.length;

  const rows = filters.map((f, i) => {
    // A quick filter shows as its chip, not as three menus.
    if (Object.values(QUICK).some((quick) => same(f, quick))) return null;
    const def = available.find((a) => a.key === f.key);
    const set = (patch: Partial<Filter>) => setFilters(filters.map((x, j) => (j === i ? { ...x, ...patch } : x)));
    return (
      <div key={i} className="flex min-w-0 flex-wrap items-center gap-2">
        <select
          aria-label={t`Filter by`}
          className={fieldChip}
          value={f.key}
          onChange={(e) => {
            const next = available.find((a) => a.key === e.target.value)!;
            set({ key: next.key, op: next.ops[0]!, value: "" });
          }}
        >
          {available.map((a) => (
            <option key={a.key} value={a.key}>
              {a.label}
            </option>
          ))}
        </select>
        <select aria-label={t`Condition`} className={fieldChip} value={f.op} onChange={(e) => set({ op: e.target.value as Op })}>
          {(def?.ops ?? []).map((op) => (
            <option key={op} value={op}>
              {FILTER_OP_LABELS[op]}
            </option>
          ))}
        </select>
        {needsValue(f.op) &&
          (def?.options.length ? (
            <select aria-label={t`Value`} className={fieldChip} value={f.value} onChange={(e) => set({ value: e.target.value })}>
              <option value="">{t`Choose…`}</option>
              {def.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          ) : (
            <input aria-label={t`Value`} className={cn(fieldChip, "w-36")} value={f.value} onChange={(e) => set({ value: e.target.value })} />
          ))}
        <Button variant="ghost" size="icon-sm" aria-label={t`Remove filter`} onClick={() => setFilters(filters.filter((_, j) => j !== i))}>
          <X />
        </Button>
      </div>
    );
  });

  return (
    <div className="min-w-0 space-y-4">
      <PageHead
        title={
          <span className="flex min-w-0 items-baseline gap-2">
            <Trans>Members</Trans>
            {total && <span className="text-body font-normal text-muted-foreground tabular-nums">{total}</span>}
          </span>
        }
        actionsClassName="w-full min-w-0 shrink gap-2 sm:w-auto"
        actions={
          <>
            {!nearby && (
              <label className="relative block min-w-0 flex-1 sm:w-72 sm:flex-none">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <input type="search" aria-label={t`Search members`} className={cn(inputClass, "h-10 w-full min-w-0 bg-card pl-9")} placeholder={t`Name or headline`} value={q} onChange={(e) => setQ(e.target.value)} />
              </label>
            )}
            <Popover.Root>
              <Popover.Trigger aria-label={t`Filters`} render={<Button variant="outline" size="lg" className={cn("relative ml-auto gap-2 px-3", count > 0 && "pr-2")} />}>
                <SlidersHorizontal />
                <span className="max-sm:hidden">
                  <Trans>Filters</Trans>
                </span>
                {count > 0 && <span className="min-w-5 rounded-full bg-primary px-1.5 text-center text-xs leading-5 text-primary-foreground">{count}</span>}
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Positioner side="bottom" align="end" sideOffset={6} className="z-50">
                  <Popover.Popup className="max-h-[var(--available-height)] w-[min(28rem,calc(100vw-2rem))] origin-[var(--transform-origin)] space-y-3 overflow-y-auto rounded-xl border bg-popover p-3 shadow-float outline-none transition-[scale,opacity] duration-(--motion-base) data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0">
                    <Popover.Title className="sr-only">
                      <Trans>Filters</Trans>
                    </Popover.Title>
                    <div className="flex flex-wrap gap-2">
                      {quicks.map((quick) => (
                        <button key={quick.name} type="button" aria-pressed={quick.on} className={cn(chipClass(quick.on), chip)} onClick={quick.toggle}>
                          {quick.name}
                        </button>
                      ))}
                    </div>
                    {!nearby && (
                      <>
                        {rows}
                        {available.length > 0 && (
                          <Button variant="ghost" size="sm" onClick={() => setFilters([...filters, { key: available[0]!.key, op: available[0]!.ops[0]!, value: "" }])}>
                            <Plus /> <Trans>Add filter</Trans>
                          </Button>
                        )}
                      </>
                    )}
                  </Popover.Popup>
                </Popover.Positioner>
              </Popover.Portal>
            </Popover.Root>
          </>
        }
      />
      {/* The quick filters that are on stay in sight, and go with one press. */}
      {quicks.some((quick) => quick.on) && (
        <div className="flex flex-wrap gap-2">
          {quicks
            .filter((quick) => quick.on)
            .map((quick) => (
              <button key={quick.name} type="button" aria-pressed className={cn(chipClass(true), chip)} onClick={quick.toggle}>
                {quick.name} <X aria-hidden />
              </button>
            ))}
        </div>
      )}
      {nearby ? (
        <Nearby onShowAll={() => setNearby(false)} />
      ) : !list.data ? (
        <QueryState query={list} skeleton={<SkeletonList variant="rows" count={6} />} />
      ) : list.data.items.length === 0 ? (
        <NoMatch q={q.trim()} filtered={active.length > 0} onClear={() => setFilters([])} />
      ) : (
        <>
          <Cards>
            {list.data.items.map((m) => (
              <MemberCard key={m.actor.id} member={m} />
            ))}
          </Cards>
          <LoadMore query={list} />
        </>
      )}
    </div>
  );
}

/** Nobody matched: go wider, or (an empty community) bring people in, which only an admin can do. */
function NoMatch({ q, filtered, onClear }: { q: string; filtered: boolean; onClear: () => void }) {
  const { t } = useLingui();
  const me = useQuery(orpc.me.get.queryOptions());
  const title = q || filtered ? t`No matching members` : t`No members yet`;
  if (q) {
    return (
      <EmptyState
        icon={Users}
        title={title}
        description={t`This looks at names and headlines. Search also reads posts and comments.`}
        action={
          <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/search" search={{ q }} />}>
            <Search /> <Trans>Search everything for “{q}”</Trans>
          </Button>
        }
      />
    );
  }
  if (filtered) {
    return (
      <EmptyState
        icon={Users}
        title={title}
        description={t`Try fewer filters.`}
        action={
          <Button size="sm" variant="outline" onClick={onClear}>
            <Trans>Clear filters</Trans>
          </Button>
        }
      />
    );
  }
  return (
    <EmptyState
      icon={Users}
      title={title}
      description={t`People show up here when they join.`}
      {...(me.data?.role === "admin"
        ? {
            action: (
              <Button size="sm" nativeButton={false} render={<Link to="/admin/invites" />}>
                <Trans>Invite people</Trans>
              </Button>
            ),
          }
        : { noAction: "Only admins invite people" })}
    />
  );
}

/** Rows on a phone, cards from 640px: three across, four from 1280px. */
const Cards = ({ children }: { children: React.ReactNode }) => <div className="min-w-0 sm:grid sm:grid-cols-3 sm:gap-3 xl:grid-cols-4">{children}</div>;

/**
 * One person. The whole card opens the profile; Follow is the icon at its corner. The grey line says whether they are
 * here now, or since when they have been.
 */
function MemberCard({ member: { actor, role, online, joinedAt, isFollowing }, detail }: { member: Omit<Member, "online" | "joinedAt" | "isFollowing" | "role"> & Partial<Member>; detail?: string }) {
  const { t } = useLingui();
  const present = actor.kind === "human" && !actor.unclaimed && online?.status === "online";
  const since = joinedAt ? formatDate(joinedAt, { year: "numeric", month: "long" }) : "";
  const line = detail ?? (present ? t`Online` : since ? t`Joined ${since}` : "");
  return (
    <article className="relative flex min-w-0 items-center gap-3 py-2 hover:bg-muted/50 max-sm:min-h-16 max-sm:border-b max-sm:last:border-b-0 sm:h-full sm:flex-col sm:gap-2 sm:rounded-xl sm:border sm:bg-card sm:px-3 sm:pt-5 sm:pb-3 sm:text-center sm:hover:border-input sm:hover:bg-card">
      <div className="relative shrink-0">
        <span className="sm:hidden">
          <ActorAvatar actor={actor} size={40} />
        </span>
        <span className="max-sm:hidden">
          <ActorAvatar actor={actor} size={72} />
        </span>
        {present && <span className="absolute right-0 bottom-0 size-2.5 rounded-full bg-success ring-2 ring-card sm:right-1 sm:bottom-1 sm:size-3.5" aria-hidden />}
      </div>
      <div className="min-w-0 flex-1 sm:flex sm:w-full sm:flex-col sm:items-center sm:gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:justify-center">
          {/* The link covers the card, so the whole card opens the profile. */}
          <Link
            to="/members/$actorId"
            params={{ actorId: actor.id }}
            className="inline-flex min-h-6 min-w-0 items-center text-sm font-semibold break-words outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
          >
            {actor.displayName}
          </Link>
          {actor.kind === "agent" && <AgentBadge />}
          {actor.unclaimed && <UnclaimedBadge />}
          {role && <RoleBadge role={role} />}
        </div>
        {actor.headline && <p className="truncate text-meta text-muted-foreground sm:line-clamp-2 sm:whitespace-normal sm:wrap-anywhere">{actor.headline}</p>}
        <MemberTags tags={actor.tags} max={1} className="max-sm:hidden sm:justify-center" />
        {/* A phone row holds two lines: this one stands in for a missing headline, or says what was asked (distance). */}
        {line && <p className={cn("max-w-full truncate text-meta text-muted-foreground sm:mt-auto sm:pt-1", actor.headline && !detail && "max-sm:hidden")}>{line}</p>}
      </div>
      {isFollowing !== undefined && <FollowButton actorId={actor.id} following={isFollowing} iconFor={actor.displayName} className="relative z-10 shrink-0 sm:absolute sm:top-2 sm:right-2" />}
    </article>
  );
}

/** "Near me" (P2): a list sorted by distance from my location, or from the browser's position. */
function Nearby({ onShowAll }: { onShowAll: () => void }) {
  const { t } = useLingui();
  const [point, setPoint] = useState<{ lat: number; lng: number } | null>(null);
  const nearby = useQuery({ ...orpc.directory.nearby.queryOptions({ input: { ...(point ?? {}), limit: 50 } }), retry: false });
  const locate = () => navigator.geolocation?.getCurrentPosition((p) => setPoint({ lat: p.coords.latitude, lng: p.coords.longitude }));
  // The one refusal the member can act on; any other failure is shown as it is, with a retry.
  const noLocation = (nearby.error as { data?: { reason?: string } } | null)?.data?.reason === "SHARE_LOCATION_PROFILE_GIVE_POINT";
  return (
    <div className="min-w-0 space-y-3">
      {noLocation && (
        <div className="space-y-3 rounded-xl border bg-card p-5 text-sm">
          <p>
            <Trans>Add your location to your profile and save its coordinates to see members near you.</Trans>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" nativeButton={false} render={<Link to="/settings/profile" />}>
              <Trans>Add location</Trans>
            </Button>
            <Button size="sm" variant="outline" onClick={locate}>
              <Trans>Use my current location</Trans>
            </Button>
          </div>
        </div>
      )}
      {!nearby.data && !noLocation && <QueryState query={nearby} />}
      {nearby.data?.items.length === 0 && (
        <EmptyState
          icon={MapPin}
          title={t`No members nearby have shared their location yet`}
          description={t`Members show up here once they add a location to their profile.`}
          action={
            <Button size="sm" variant="outline" onClick={onShowAll}>
              <Trans>Show all members</Trans>
            </Button>
          }
        />
      )}
      {!!nearby.data?.items.length && (
        <Cards>
          {nearby.data.items.map((m) => {
            const distance = m.distanceKm < 1 ? `< ${formatNumber(1, { style: "unit", unit: "kilometer" })}` : formatNumber(m.distanceKm, { style: "unit", unit: "kilometer" });
            return <MemberCard key={m.actor.id} member={{ actor: m.actor }} detail={m.location ? `${distance} · ${m.location}` : distance} />;
          })}
        </Cards>
      )}
    </div>
  );
}
