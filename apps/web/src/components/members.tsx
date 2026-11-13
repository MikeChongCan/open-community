import { PreviewCard } from "@base-ui/react/preview-card";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Bot, MessageSquare, UserCheck, UserPlus } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { formatFieldValue, onlineLabel, tagTextColor, type Client } from "@terminus/client";
import { ActorAvatar, AgentBadge, UnclaimedBadge } from "@/components/actor";
import { levelTitle, levelUnlockText, useGamification } from "@/components/levels";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { RESTRICTION_TEXT } from "@/lib/chat";
import { cn } from "@/lib/utils";
import { inputClass } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/states";

export type MemberProfile = Awaited<ReturnType<Client["members"]["profile"]>>;
export type MemberTag = NonNullable<MemberProfile["actor"]["tags"]>[number];
export type ProfileField = Awaited<ReturnType<Client["profileFields"]["list"]>>["items"][number];
export type FieldValue = MemberProfile["fields"][number]["value"];
type Online = MemberProfile["online"];

/** Member tags next to a name (design v0.4: "🏆 九月之星"): icon, background colour, name. Admin-only ones are dashed. */
export function MemberTags({ tags, className }: { tags?: MemberTag[]; className?: string }) {
  if (!tags?.length) return null;
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-1", className)}>
      {tags.map((t) => (
        <span
          key={t.id}
          className={cn("inline-flex items-center gap-1 rounded-sm px-1.5 py-px text-xs font-medium", !t.isPublic && "border border-dashed border-input")}
          style={{ backgroundColor: t.color, color: tagTextColor(t.color) }}
          title={t.isPublic ? undefined : "仅管理员可见"}
        >
          {t.imageUrl ? <img src={t.imageUrl} alt="" className="size-3.5 rounded-[3px] object-cover" /> : t.emoji}
          {t.name}
        </span>
      ))}
    </span>
  );
}

export { AgentBadge, UnclaimedBadge } from "@/components/actor";

const dotClass = { online: "bg-success", idle: "bg-warning", offline: "bg-input" } as const;

export function OnlineDot({ online, className }: { online: Online; className?: string }) {
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", dotClass[online.status], className)} aria-label={onlineLabel(online)} />;
}

export function OnlineText({ online }: { online: Online }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-meta text-muted-foreground">
      <OnlineDot online={online} /> {onlineLabel(online)}
    </span>
  );
}

/** Follow (hear when they post) or stop following. */
export function FollowButton({ actorId, following, size = "sm" }: { actorId: string; following: boolean; size?: "sm" | "default" }) {
  const queryClient = useQueryClient();
  const onSuccess = () => queryClient.invalidateQueries({ queryKey: orpc.members.key() }).then(() => queryClient.invalidateQueries({ queryKey: orpc.directory.key() }));
  const follow = useMutation(orpc.members.follow.mutationOptions({ onSuccess }));
  const unfollow = useMutation(orpc.members.unfollow.mutationOptions({ onSuccess }));
  const me = useQuery(orpc.me.get.queryOptions());
  const error = follow.error ?? unfollow.error;
  // Nobody follows themselves (the directory lists the viewer too).
  if (me.data?.id === actorId) return null;
  return (
    <span className="inline-flex flex-col">
      <Button
        size={size}
        variant={following ? "secondary" : "default"}
        disabled={follow.isPending || unfollow.isPending}
        onClick={() => (following ? unfollow : follow).mutate({ actorId })}
      >
        {following ? <UserCheck /> : <UserPlus />} {following ? "已关注" : "关注"}
      </Button>
      {error && <span className="mt-1 text-xs text-destructive">{error.message}</span>}
    </span>
  );
}

/** Opens (or starts) the DM; when they cannot be messaged the reason is written next to a disabled button. */
export function MessageButton({ actorId, restriction, size = "sm" }: { actorId: string; restriction: MemberProfile["messageRestriction"]; size?: "sm" | "default" }) {
  const navigate = useNavigate();
  const open = useMutation(
    orpc.chat.openDm.mutationOptions({ onSuccess: (c) => navigate({ to: "/messages/$roomId", params: { roomId: c.id }, search: { thread: undefined } }) }),
  );
  if (restriction === "recipient_unclaimed") return null;
  return (
    <span className="inline-flex items-center gap-2">
      <Button size={size} variant="outline" disabled={!!restriction || open.isPending} onClick={() => open.mutate({ actorId })}>
        <MessageSquare /> 发消息
      </Button>
      {restriction && <span className="text-xs text-muted-foreground">{restriction === "level_too_low" ? <DmLevelText /> : RESTRICTION_TEXT[restriction]}</span>}
      {open.error && <span className="text-xs text-destructive">{open.error.message}</span>}
    </span>
  );
}

/** "第 3 级解锁私信", from the community's DM level. */
function DmLevelText() {
  const g = useGamification();
  return <>{g.data ? `${levelUnlockText(g.data.dmMinLevel)}私信` : RESTRICTION_TEXT.level_too_low}</>;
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
          <PreviewCard.Popup className="w-80 origin-[var(--transform-origin)] rounded-2xl border bg-background p-4 shadow-lg transition-[scale,opacity] duration-100 data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0">
            <HoverCardBody actorId={actorId} />
          </PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </PreviewCard.Root>
  );
}

function HoverCardBody({ actorId }: { actorId: string }) {
  const profile = useQuery(orpc.members.profile.queryOptions({ input: { actorId } }));
  const p = profile.data;
  if (!p) return <Skeleton className="h-24 rounded-2xl" />;
  const agent = p.actor.kind === "agent";
  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-start gap-3">
        <ActorAvatar actor={p.actor} size={44} />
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
          {p.agent.description ?? "社区 Agent"}
          {p.agent.owner && ` · 负责人 ${p.agent.owner.displayName}`}
        </p>
      )}
      <div className="flex items-center gap-3 text-meta text-muted-foreground">
        {p.level && (
          <Link to="/leaderboard" className="hover:underline">
            {levelTitle({ level: p.level.level, name: p.level.name })} · {p.level.points} 积分
          </Link>
        )}
        <span>{p.followerCount} 关注者</span>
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
          <span key={v} className="rounded-full border border-input px-2 py-0.5 text-xs">
            {v}
          </span>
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
  const text = typeof value === "string" || typeof value === "number" ? String(value) : "";
  const label = (
    <span className="font-medium">
      {field.label}
      {!field.required && <span className="font-normal text-muted-foreground">（选填）</span>}
      {field.adminOnly && <span className="ml-1 text-xs font-normal text-muted-foreground">仅管理员可见</span>}
    </span>
  );
  let input: ReactNode;
  switch (field.type) {
    case "long_text":
      input = <textarea className={inputClass} rows={4} maxLength={5000} disabled={disabled} value={text} onChange={(e) => onChange(e.target.value)} />;
      break;
    case "number":
      input = <input className={inputClass} type="number" disabled={disabled} value={text} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))} />;
      break;
    case "link":
      input = <input className={inputClass} type="url" placeholder="https://" maxLength={2000} disabled={disabled} value={text} onChange={(e) => onChange(e.target.value)} />;
      break;
    case "dropdown":
      input = (
        <select className={inputClass} disabled={disabled} value={text} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">请选择</option>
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
                className={cn("rounded-full border px-2.5 py-1 text-xs", on ? "border-accent-foreground/40 bg-accent text-accent-foreground" : "border-input")}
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
          onChange({ label: loc.label || "我的位置", lat: Math.round(pos.coords.latitude * 1000) / 1000, lng: Math.round(pos.coords.longitude * 1000) / 1000 }),
        );
      input = (
        <span className="flex flex-col gap-1.5">
          <span className="flex gap-2">
            <input className={inputClass} placeholder="城市或地区" maxLength={255} disabled={disabled} value={loc.label} onChange={(e) => onChange({ ...loc, label: e.target.value })} />
            <Button type="button" variant="outline" disabled={disabled} onClick={locate}>
              使用当前位置
            </Button>
          </span>
          <span className="text-xs text-muted-foreground">
            {loc.lat != null ? `已记录坐标（约 ${loc.lat}, ${loc.lng}），用于"附近的人"。` : "不记录坐标时，不会出现在\"附近的人\"里。"}
            {loc.lat != null && (
              <button type="button" className="ml-1 underline" onClick={() => onChange({ label: loc.label })}>
                清除坐标
              </button>
            )}
          </span>
        </span>
      );
      break;
    }
    default:
      input = <input className={inputClass} maxLength={255} disabled={disabled} value={text} onChange={(e) => onChange(e.target.value)} />;
  }
  // Several controls (option chips, a location's input and button) cannot share one <label>: clicking its text
  // would press the first chip, and that chip would take the whole label as its name.
  const Wrapper = field.type === "multi_select" || field.type === "location" ? "div" : "label";
  return (
    <Wrapper className="block space-y-1.5 text-sm" {...(Wrapper === "div" ? { role: "group", "aria-label": field.label } : {})}>
      {label}
      {field.description && <span className="block text-xs text-muted-foreground">{field.description}</span>}
      {input}
    </Wrapper>
  );
}

/** Skool-style 12-month activity heatmap: one square per day, weeks as columns. */
export function Heatmap({ data }: { data: { from: string; to: string; days: { date: string; count: number }[]; total: number } }) {
  const counts = new Map(data.days.map((d) => [d.date, d.count]));
  const start = new Date(`${data.from}T00:00:00Z`);
  // Start the grid on a Sunday so rows are weekdays.
  start.setUTCDate(start.getUTCDate() - start.getUTCDay());
  const end = new Date(`${data.to}T00:00:00Z`);
  const weeks: { date: string; count: number; inRange: boolean }[][] = [];
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const date = d.toISOString().slice(0, 10);
    if (d.getUTCDay() === 0) weeks.push([]);
    weeks.at(-1)!.push({ date, count: counts.get(date) ?? 0, inRange: date >= data.from });
  }
  // Most recent weeks first in view on narrow screens.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollLeft = scroller.current.scrollWidth;
  }, [data]);
  const level = (n: number) => (n === 0 ? "bg-muted" : n === 1 ? "bg-success/50" : n <= 3 ? "bg-success/75" : "bg-success");
  return (
    <div className="space-y-2">
      <div ref={scroller} className="overflow-x-auto">
        <div className="flex gap-[3px]">
          {weeks.map((week, i) => (
            <div key={i} className="flex flex-col gap-[3px]">
              {week.map((day) => (
                <span key={day.date} title={`${day.date}：${day.count} 次`} className={cn("size-2.5 rounded-[2px]", day.inRange ? level(day.count) : "bg-transparent")} />
              ))}
            </div>
          ))}
        </div>
      </div>
      <p className="text-meta text-muted-foreground">过去 12 个月发帖和评论 {data.total} 次</p>
    </div>
  );
}
