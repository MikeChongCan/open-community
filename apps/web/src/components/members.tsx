import { PreviewCard } from "@base-ui/react/preview-card";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { MessageSquare, UserCheck, UserPlus } from "lucide-react";
import { type ReactNode, useId } from "react";
import { msg, plural } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { formatDate, formatFieldValue, onlineLabel, tagColors, type Client } from "@terminus/client";
import { ActorAvatar, AgentBadge, UnclaimedBadge } from "@/components/actor";
import { levelTitle, useGamification } from "@/components/levels";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { RESTRICTION_TEXT } from "@/lib/chat";
import { cn } from "@/lib/utils";
import { inputClass } from "@/components/ui/input";
import { Skeleton, QueryState } from "@/components/ui/states";
import { chipClass } from "@/components/ui/chip";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/ui/toast";

export type MemberProfile = Awaited<ReturnType<Client["members"]["profile"]>>;
export type MemberTag = NonNullable<MemberProfile["actor"]["tags"]>[number];
export type ProfileField = Awaited<ReturnType<Client["profileFields"]["list"]>>["items"][number];
export type FieldValue = MemberProfile["fields"][number]["value"];
type Online = MemberProfile["online"];

/** A tag's emoji. Many are dark drawings, so on the dark theme's deep tag colours they get a light rim. */
function TagEmoji({ emoji }: { emoji: string }) {
  return (
    <span aria-hidden className="dark:[filter:drop-shadow(0_0_1px_var(--foreground))_drop-shadow(0_0_1px_var(--foreground))]">
      {emoji}
    </span>
  );
}

/** Member tags next to a name (design v0.4: "🏆 Star of September"): icon, background colour, name. Admin-only ones are dashed. */
export function MemberTags({ tags, max, className }: { tags?: MemberTag[]; /** How many show; the rest fold into "+N". */ max?: number; className?: string }) {
  const { t } = useLingui();
  if (!tags?.length) return null;
  const rest = tags.slice(max ?? tags.length);
  const restNames = rest.map((tag) => tag.name).join(", ");
  return (
    <span className={cn("inline-flex max-w-full min-w-0 flex-wrap items-center gap-1", className)}>
      {tags.slice(0, max).map((tag) => {
        // Both themes' chip colours at once, so a theme change needs no recalculation.
        const light = tagColors(tag.color, "light");
        const dark = tagColors(tag.color, "dark");
        const vars: Record<`--${string}`, string> = { "--tag": light.background, "--tag-text": light.text, "--tag-dark": dark.background, "--tag-dark-text": dark.text };
        return (
          <span
            key={tag.id}
            className={cn("inline-flex max-w-full min-w-0 items-center gap-1 rounded-sm bg-(--tag) px-1.5 py-px text-xs font-medium wrap-break-word text-(color:--tag-text) dark:bg-(--tag-dark) dark:text-(color:--tag-dark-text)", !tag.isPublic && "border border-dashed border-input")}
            style={vars}
            title={tag.isPublic ? undefined : t`Visible to admins only`}
          >
            {tag.imageUrl ? <img src={tag.imageUrl} alt="" className="size-3.5 shrink-0 rounded-[3px] object-cover" /> : tag.emoji && <TagEmoji emoji={tag.emoji} />}
            <span className="min-w-0">{tag.name}</span>
          </span>
        );
      })}
      {rest.length > 0 && (
        <Badge title={restNames}>
          +{rest.length}
          <span className="sr-only">: {restNames}</span>
        </Badge>
      )}
    </span>
  );
}

export { AgentBadge, UnclaimedBadge } from "@/components/actor";

const dotClass = { online: "bg-success", idle: "bg-warning", offline: "bg-input" } as const;

export function OnlineText({ online }: { online: Online }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-meta text-muted-foreground">
      <span className={cn("inline-block size-2 shrink-0 rounded-full", dotClass[online.status])} aria-hidden /> {onlineLabel(online)}
    </span>
  );
}

const ROLE_LABELS = { admin: msg`Admin`, moderator: msg`Moderator` };

/** "Admin" or "Moderator" after a name: who to ask. Nothing for a plain member. */
export function RoleBadge({ role }: { role: MemberProfile["role"] }) {
  const { t } = useLingui();
  if (role === "member") return null;
  return <Badge>{t(ROLE_LABELS[role])}</Badge>;
}

/** Follow (hear when they post) or stop following. */
export function FollowButton({
  actorId,
  following,
  size = "sm",
  iconFor,
  className,
}: {
  actorId: string;
  following: boolean;
  size?: "sm" | "default" | "lg";
  /** Their name: the button is then the 32px icon alone, filled while following. */
  iconFor?: string;
  className?: string;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const onSuccess = () => queryClient.invalidateQueries({ queryKey: orpc.members.key() }).then(() => queryClient.invalidateQueries({ queryKey: orpc.directory.key() }));
  const onError = (e: Error) => toast({ message: e.message, tone: "error" });
  const follow = useMutation(orpc.members.follow.mutationOptions({ onSuccess, onError }));
  const unfollow = useMutation(orpc.members.unfollow.mutationOptions({ onSuccess, onError }));
  const me = useQuery(orpc.me.get.queryOptions());
  // Nobody follows themselves (the directory lists the viewer too).
  if (me.data?.id === actorId) return null;
  const toggle = () => (following ? unfollow : follow).mutate({ actorId });
  const pending = follow.isPending || unfollow.isPending;
  if (iconFor !== undefined) {
    return (
      <Button
        size="icon-sm"
        variant="ghost"
        // What I did is blue (design §1).
        className={cn("after:absolute after:-inset-1.5 after:content-['']", following ? "bg-accent text-accent-foreground hover:bg-accent" : "text-muted-foreground", className)}
        aria-label={t`Follow ${iconFor}`}
        aria-pressed={following}
        title={following ? t`Following` : t`Follow`}
        disabled={pending}
        onClick={toggle}
      >
        {following ? <UserCheck /> : <UserPlus />}
      </Button>
    );
  }
  return (
    // What I did is blue (design §1): a blue check and label. No fill: a filled pill is where you are.
    <Button size={size} variant={following ? "outline" : "default"} className={cn(following && "text-accent-foreground", className)} disabled={pending} onClick={toggle}>
      {following ? <UserCheck /> : <UserPlus />} {following ? <Trans>Following</Trans> : <Trans>Follow</Trans>}
    </Button>
  );
}

/**
 * Opens (or starts) the DM; when they cannot be messaged the reason is written next to a disabled button. In a row of
 * equal buttons the reason takes a line of its own under the row (the row wraps; the button keeps its place).
 */
export function MessageButton({ actorId, restriction, size = "sm", className }: { actorId: string; restriction: MemberProfile["messageRestriction"]; size?: "sm" | "default" | "lg"; className?: string }) {
  const navigate = useNavigate();
  const open = useMutation(
    orpc.chat.openDm.mutationOptions({
      onSuccess: (c) => navigate({ to: "/messages/$roomId", params: { roomId: c.id }, search: { thread: undefined } }),
      onError: (e) => toast({ message: e.message, tone: "error" }),
    }),
  );
  if (restriction === "recipient_unclaimed") return null;
  return (
    <>
      <Button size={size} variant="outline" className={className} disabled={!!restriction || open.isPending} onClick={() => open.mutate({ actorId })}>
        <MessageSquare /> <Trans context="verb">Message</Trans>
      </Button>
      {restriction && <span className="order-last basis-full text-meta text-muted-foreground">{restriction === "level_too_low" ? <DmLevelText /> : RESTRICTION_TEXT[restriction]}</span>}
    </>
  );
}

/** "Messaging unlocks at level 3", from the community's DM level. */
function DmLevelText() {
  const g = useGamification();
  const level = g.data?.dmMinLevel;
  return <>{g.data ? <Trans>Messaging unlocks at level {level}</Trans> : RESTRICTION_TEXT.level_too_low}</>;
}

/** A name that opens a hover card (Web HoverCard, design system §5) and links to the profile. */
export function MemberHoverCard({ actorId, children, className }: { actorId: string; children: ReactNode; className?: string }) {
  return (
    <PreviewCard.Root>
      <PreviewCard.Trigger
        className={cn("hover:underline", className)}
        render={<Link to="/members/$actorId" params={{ actorId }} />}
        delay={400}
      >
        {children}
      </PreviewCard.Trigger>
      <PreviewCard.Portal>
        <PreviewCard.Positioner sideOffset={6} align="start" className="z-50">
          <PreviewCard.Popup className="w-80 origin-[var(--transform-origin)] rounded-xl border bg-popover p-4 shadow-float transition-[scale,opacity] duration-(--motion-base) data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0">
            <HoverCardBody actorId={actorId} />
          </PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </PreviewCard.Root>
  );
}

function HoverCardBody({ actorId }: { actorId: string }) {
  const profile = useQuery(orpc.members.profile.queryOptions({ input: { actorId } }));
  const { t } = useLingui();
  const p = profile.data;
  if (!p) return <QueryState compact query={profile} skeleton={<Skeleton className="h-24 rounded-xl" />} />;
  const agent = p.actor.kind === "agent";
  const ownerName = p.agent?.owner?.displayName;
  const points = p.level?.points ?? 0;
  const followers = p.followerCount;
  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-start gap-3">
        <ActorAvatar actor={p.actor} size={44} showLevel />
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Link to="/members/$actorId" params={{ actorId }} className="font-semibold hover:underline">
              {p.actor.displayName}
            </Link>
            {agent && <AgentBadge />}
            {p.actor.unclaimed && <UnclaimedBadge />}
          </div>
          {p.actor.headline && <p className="text-meta text-muted-foreground">{p.actor.headline}</p>}
          {!agent && !p.actor.unclaimed && <OnlineText online={p.online} />}
        </div>
      </div>
      <MemberTags tags={p.actor.tags} />
      {agent && p.agent && (
        <p className="text-meta text-muted-foreground">
          {p.agent.description ?? t`Community Agent`}
          {p.agent.owner && <> · {t`Owner: ${ownerName}`}</>}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
        {p.level && (
          <Link to="/leaderboard" className="hover:underline">
            {levelTitle(p.level)} · <Plural value={points} one="# point" other="# points" />
          </Link>
        )}
        <span>
          <Plural value={followers} one="# follower" other="# followers" />
        </span>
      </div>
      {!p.isMe && (
        <div className="flex flex-wrap gap-2">
          <FollowButton actorId={actorId} following={p.isFollowing} />
          <MessageButton actorId={actorId} restriction={p.messageRestriction} />
        </div>
      )}
    </div>
  );
}

/** A field value on a profile: links are clickable, multi-selects are chips. */
export function FieldValueView({ type, value }: { type: ProfileField["type"]; value: FieldValue }) {
  if (type === "link" && typeof value === "string") {
    return (
      <a href={value} target="_blank" rel="noreferrer noopener" className="break-all text-accent-foreground hover:underline">
        {value.replace(/^https?:\/\//, "")}
      </a>
    );
  }
  if (Array.isArray(value)) {
    return (
      <span className="flex flex-wrap gap-1">
        {value.map((v) => (
          <Badge key={v} className="min-w-0 shrink whitespace-normal">
            {v}
          </Badge>
        ))}
      </span>
    );
  }
  return <span className="whitespace-pre-wrap">{formatFieldValue(value)}</span>;
}

export { inputClass } from "@/components/ui/input";

type Editable = Pick<ProfileField, "id" | "type" | "label" | "options" | "required" | "description"> & { adminOnly?: boolean };

/** The input for one profile field, by type (sign-up form, onboarding and profile settings). */
export function FieldInput({ field, value, onChange, disabled }: { field: Editable; value: FieldValue | null; onChange: (v: FieldValue | null) => void; disabled?: boolean }) {
  const { t } = useLingui();
  const id = useId();
  const text = typeof value === "string" || typeof value === "number" ? String(value) : "";
  const label = (
    <span className="font-medium">
      {field.label}
      {!field.required && <span className="font-normal text-muted-foreground"> {t`(optional)`}</span>}
      {field.adminOnly && <span className="ml-1 text-meta font-normal text-muted-foreground">
          <Trans>Visible to admins only</Trans>
        </span>}
    </span>
  );
  let input: ReactNode;
  switch (field.type) {
    case "long_text":
      input = <textarea id={id} className={inputClass} rows={4} maxLength={5000} disabled={disabled} value={text} onChange={(e) => onChange(e.target.value)} />;
      break;
    case "number":
      input = <input id={id} className={inputClass} type="number" disabled={disabled} value={text} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))} />;
      break;
    case "link":
      input = <input id={id} className={inputClass} type="url" placeholder="https://" maxLength={2000} disabled={disabled} value={text} onChange={(e) => onChange(e.target.value)} />;
      break;
    case "dropdown":
      input = (
        <select id={id} className={inputClass} disabled={disabled} value={text} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">{t`Select…`}</option>
          {field.options.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      );
      break;
    case "multi_select": {
      const chosen = Array.isArray(value) ? value : [];
      input = (
        <span className="flex flex-wrap gap-1.5">
          {field.options.map((o) => {
            const on = chosen.includes(o);
            return (
              <button
                key={o}
                type="button"
                disabled={disabled}
                aria-pressed={on}
                className={cn(chipClass(on), "px-2.5 py-1 text-meta")}
                onClick={() => onChange(on ? chosen.filter((c) => c !== o) : [...chosen, o])}
              >
                {o}
              </button>
            );
          })}
        </span>
      );
      break;
    }
    case "location": {
      const loc = value && typeof value === "object" && !Array.isArray(value) ? value : { label: "" };
      const locate = () =>
        navigator.geolocation?.getCurrentPosition((pos) =>
          onChange({ label: loc.label || t`My location`, lat: Math.round(pos.coords.latitude * 1000) / 1000, lng: Math.round(pos.coords.longitude * 1000) / 1000 }),
        );
      input = (
        <span className="flex flex-col gap-1.5">
          <span className="flex flex-wrap gap-2 sm:flex-nowrap">
            <input aria-label={t`City or region`} className={inputClass} placeholder={t`City or region`} maxLength={255} disabled={disabled} value={loc.label} onChange={(e) => onChange({ ...loc, label: e.target.value })} />
            <Button type="button" variant="outline" className="shrink-0" disabled={disabled} onClick={locate}>
              <Trans>Use current location</Trans>
            </Button>
          </span>
          <span className="text-meta text-muted-foreground">
            {loc.lat != null ? <CoordinatesNote lat={loc.lat} lng={loc.lng} /> : <Trans>Without coordinates, you won't appear in "People nearby".</Trans>}
            {loc.lat != null && (
              <button type="button" className="ml-1 underline" onClick={() => onChange({ label: loc.label })}>
                <Trans>Clear coordinates</Trans>
              </button>
            )}
          </span>
        </span>
      );
      break;
    }
    default:
      input = <input id={id} className={inputClass} maxLength={255} disabled={disabled} value={text} onChange={(e) => onChange(e.target.value)} />;
  }
  const description = field.description && <span className="block text-meta text-muted-foreground">{field.description}</span>;
  // Option chips and a location's input and button are several controls: they form a group named by the field.
  if (field.type === "multi_select" || field.type === "location") {
    return (
      <div role="group" aria-label={field.label} className="block space-y-1.5 text-sm">
        {label}
        {description}
        {input}
      </div>
    );
  }
  return (
    <div className="block space-y-1.5 text-sm">
      <label htmlFor={id} className="block">
        {label}
      </label>
      {description}
      {input}
    </div>
  );
}

type HeatmapData = { from: string; to: string; days: { date: string; count: number }[]; total: number };

/** The last six months of the year the API sends: weeks as columns, from a Sunday, so rows are weekdays. */
export function recentActivity(data: HeatmapData) {
  const end = new Date(`${data.to}T00:00:00Z`);
  const from = new Date(end);
  from.setUTCMonth(from.getUTCMonth() - 6);
  from.setUTCDate(from.getUTCDate() + 1);
  const first = from.toISOString().slice(0, 10);
  const counts = new Map(data.days.map((d) => [d.date, d.count]));
  const start = new Date(from);
  start.setUTCDate(start.getUTCDate() - start.getUTCDay());
  const days: { date: string; count: number; inRange: boolean }[] = [];
  for (let d = start; d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const date = d.toISOString().slice(0, 10);
    days.push({ date, count: counts.get(date) ?? 0, inRange: date >= first });
  }
  return { days, total: days.reduce((n, d) => (d.inRange ? n + d.count : n), 0) };
}

/** Six months of activity, one square per day. It takes the width it is given. */
export function Heatmap({ data }: { data: HeatmapData }) {
  const { days, total } = recentActivity(data);
  const dayTitle = (date: string, count: number) => {
    const day = formatDate(new Date(`${date}T00:00:00Z`), { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
    return plural(count, { one: `${day}: # time`, other: `${day}: # times` });
  };
  const level = (n: number) => (n === 0 ? "bg-muted" : n === 1 ? "bg-success/50" : n <= 3 ? "bg-success/75" : "bg-success");
  return (
    <div className="space-y-2">
      <div className="grid max-w-[22rem] grid-flow-col grid-rows-7 gap-0.5" style={{ gridTemplateColumns: `repeat(${Math.ceil(days.length / 7)}, minmax(0, 1fr))` }}>
        {days.map((day) => (
          <span key={day.date} title={day.inRange ? dayTitle(day.date, day.count) : undefined} className={cn("aspect-square rounded-[2px]", day.inRange ? level(day.count) : "bg-transparent")} />
        ))}
      </div>
      <p className="text-meta text-muted-foreground">
        <Plural value={total} one="# post or comment in the last 6 months" other="# posts and comments in the last 6 months" />
      </p>
    </div>
  );
}

function CoordinatesNote({ lat, lng }: { lat: number; lng: number | null | undefined }) {
  return <Trans>Coordinates saved (about {lat}, {lng}), used for "People nearby".</Trans>;
}
