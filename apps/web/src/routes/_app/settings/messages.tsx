import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { ActorAvatar } from "@/components/actor";
import { RestrictedAction } from "@/components/restricted-action";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { RESTRICTION_TEXT } from "@/lib/chat";
import { cn } from "@/lib/utils";
import { PageSkeleton, QueryState, SkeletonList } from "@/components/ui/states";

export const Route = createFileRoute("/_app/settings/messages")({ component: MessageSettings });

/** Privacy and messages: who can DM me, whether agents may message me first, and my block list (design: DM safety). */
function MessageSettings() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const settings = useQuery(orpc.chat.settings.queryOptions());
  const blocks = useQuery(orpc.chat.blocks.queryOptions());
  const invalidate = () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() });
  const update = useMutation(orpc.chat.updateSettings.mutationOptions({ onSuccess: invalidate }));
  const unblock = useMutation(orpc.chat.unblock.mutationOptions({ onSuccess: invalidate }));
  const s = settings.data;
  if (!s) return <QueryState query={settings} skeleton={<PageSkeleton />} />;
  const minDays = s.community.dmMinDaysSinceJoin;
  const blockedCount = s.blockedCount;
  const choice = (on: boolean, label: string, note: string) => (
    <label className={cn("flex items-start gap-3 rounded-lg border p-3 text-sm", s.allowDms === on && "border-primary bg-accent/40")}>
      <input type="radio" name="who" className="mt-1" checked={s.allowDms === on} disabled={update.isPending} onChange={() => update.mutate({ allowDms: on })} />
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-meta text-muted-foreground">{note}</span>
      </span>
    </label>
  );

  return (
    <div className="space-y-8">
      <div>
        <Link to="/messages" className="text-sm text-muted-foreground hover:underline">
          ← <Trans>Messages</Trans>
        </Link>
        <h1 className="mt-2 font-sans font-semibold text-title">
          <Trans>Privacy and messages</Trans>
        </h1>
      </div>

      {(s.disabledByAdmin || !s.community.dmsEnabled) && (
        <RestrictedAction title={t`Direct messages are restricted`} reason={RESTRICTION_TEXT[s.disabledByAdmin ? "dms_disabled" : "community_dms_off"]} />
      )}

      <section className="space-y-3">
        <h2 className="text-body font-semibold">
          <Trans>Who can message me</Trans>
        </h2>
        {choice(true, t`All members`, t`Admins and moderators can always contact you`)}
        {choice(false, t`Turn off direct messages`, t`Existing conversations are hidden. Only admins and moderators can contact you, and you can reply to them.`)}
        {s.community.dmMinDaysSinceJoin > 0 && (
          <p className="text-meta text-muted-foreground">
            <Plural
              value={minDays}
              one="New members can message other members # day after joining."
              other="New members can message other members # days after joining."
            />
          </p>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">
          <Trans>Agent messages</Trans>
        </h2>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-1" checked={s.allowAgentDms} disabled={update.isPending} onChange={(e) => update.mutate({ allowAgentDms: e.target.checked })} />
          <span>
            <Trans>Community Agents can message me first</Trans>
            <span className="block text-meta text-muted-foreground">
              <Trans>When off, you only get messages from Agents you have contacted yourself.</Trans>
            </span>
          </span>
        </label>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">
          <Trans>Blocked</Trans>{" "}
          {s.blockedCount > 0 && (
            <span className="font-normal text-muted-foreground">
              <Plural value={blockedCount} one="# person" other="# people" />
            </span>
          )}
        </h2>
        <p className="text-meta text-muted-foreground">
          <Trans>People you block can't exchange direct messages with you (group messages are not affected), and they are not notified. Admins and moderators can't be blocked.</Trans>
        </p>
        <div className="divide-y rounded-xl border">
          {blocks.data?.items.map((b) => (
            <div key={b.actor.id} className="flex items-center gap-3 p-3 text-sm">
              <ActorAvatar actor={b.actor} size={32} />
              <span className="min-w-0 flex-1 truncate font-medium">{b.actor.displayName}</span>
              <Button size="sm" variant="ghost" disabled={unblock.isPending} onClick={() => unblock.mutate({ actorId: b.actor.id })}>
                <Trans>Unblock</Trans>
              </Button>
            </div>
          ))}
          {!blocks.data && <QueryState compact query={blocks} skeleton={<SkeletonList className="border-0" count={1} />} />}
          {blocks.data?.items.length === 0 && <p className="p-3 text-sm text-muted-foreground">
              <Trans>You have not blocked anyone.</Trans>
            </p>}
        </div>
      </section>
      {update.error && <p className="text-sm text-destructive">{update.error.message}</p>}
    </div>
  );
}
