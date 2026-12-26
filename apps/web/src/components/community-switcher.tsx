import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { joinTarget } from "@terminus/client";
import { CommunityMark } from "@/components/actor";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Menu, MenuItem, menuRow, MenuSeparator } from "@/components/ui/menu";
import { inputClass } from "@/components/ui/input";
import { client, orpc } from "@/lib/api";
import { cn } from "@/lib/utils";

const ROLE_LABELS = { admin: msg`Admin`, moderator: msg`Moderator`, member: msg`Member` } as const;

/**
 * Enter the community the session now works in: every cached query belonged to the previous one, so the cache is
 * reset and the route guards run again (they send a member awaiting approval to /pending), from that community's home.
 */
function useEnterCommunity() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return async () => {
    await queryClient.resetQueries();
    await router.navigate({ to: "/" });
    await router.invalidate();
  };
}

export function useSwitchCommunity() {
  const enter = useEnterCommunity();
  return useMutation({
    mutationFn: async (communityId: string) => {
      await client.me.switchCommunity({ communityId });
      await enter();
    },
  });
}

/** The community name at the top left; members of several communities switch or join another from its menu. */
export function CommunitySwitcher() {
  const { t } = useLingui();
  const about = useQuery(orpc.community.about.queryOptions());
  const mine = useQuery(orpc.me.communities.queryOptions());
  const switching = useSwitchCommunity();
  const [joining, setJoining] = useState(false);
  const name = about.data?.name ?? "";
  const label = (
    <>
      <CommunityMark name={name} logoUrl={about.data?.logoUrl ?? null} />
      <span className="truncate text-body">{name}</span>
    </>
  );
  const communities = mine.data?.items ?? [];
  if (communities.length < 2) {
    return (
      <Link to="/" className="flex h-11 min-w-0 items-center gap-2.5 rounded-md px-1 font-semibold" aria-label={t`${name} home`}>
        {label}
      </Link>
    );
  }
  const target = communities.find((c) => c.id === switching.variables);
  const othersUnread = communities.some((c) => c.id !== mine.data?.activeCommunityId && c.hasUnread);
  return (
    <>
      <Menu
        label={t`${name}, switch community`}
        triggerClassName="flex h-11 min-w-0 items-center gap-2.5 rounded-md px-1 font-semibold outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background data-popup-open:bg-muted"
        align="start"
        className="w-72"
        trigger={
          <>
            {label}
            <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
            {othersUnread && <span role="img" aria-label={t`New activity in other communities`} className="size-2 shrink-0 rounded-full bg-primary" />}
          </>
        }
      >
        <p className="px-2.5 pt-1.5 pb-1 text-meta text-muted-foreground">
          <Trans>My communities</Trans>
        </p>
        {communities.map((c) => {
          const active = c.id === mine.data?.activeCommunityId;
          return (
            <MenuItem
              key={c.id}
              onClick={() => !active && switching.mutate(c.id)}
              className={cn(menuRow, "min-h-11 font-normal")}
            >
              <CommunityMark name={c.name} logoUrl={c.logoUrl} size={28} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{c.name}</span>
                <span className="block truncate text-meta text-muted-foreground">{c.status === "pending" ? t`Awaiting approval` : t(ROLE_LABELS[c.role])}</span>
              </span>
              {c.hasUnread && !active && <span role="img" aria-label={t`New activity`} className="size-2 shrink-0 rounded-full bg-primary" />}
              {active && <Check className="size-4 shrink-0 text-primary" aria-label={t`Current community`} />}
            </MenuItem>
          );
        })}
        <MenuSeparator />
        <MenuItem
          onClick={() => setJoining(true)}
          className={menuRow}
        >
          <Plus className="size-4 shrink-0 text-muted-foreground" /> <Trans>Join a community</Trans>
        </MenuItem>
      </Menu>
      <JoinCommunityDialog open={joining} onOpenChange={setJoining} />
      {switching.isPending && <SwitchingOverlay name={target?.name} />}
    </>
  );
}

function SwitchingOverlay({ name }: { name?: string }) {
  return (
    <div role="status" className="fixed inset-0 z-[60] flex items-center justify-center bg-background/80 backdrop-blur-sm">
      <p className="text-sm text-muted-foreground">{name ? <Trans>Entering {name}…</Trans> : <Trans>Entering the community…</Trans>}</p>
    </div>
  );
}

/** "Join a community": an invite link or code, or a community's link or slug; the community's own join rules apply. */
export function JoinCommunityDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useLingui();
  const enter = useEnterCommunity();
  const [text, setText] = useState("");
  const join = useMutation({
    mutationFn: async () => {
      const target = joinTarget(text);
      if (!target) throw new Error(t`Enter an invite code or a community link`);
      await client.communities.join(target);
      onOpenChange(false);
      setText("");
      await enter();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    join.mutate();
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t`Join a community`} description={t`Enter an invite code or invite link, or a community's link or handle.`}>
      <form onSubmit={submit} className="space-y-3">
        <input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t`e.g. https://…/invite/… or book-club`}
          aria-label={t`Invite code or community link`}
          className={cn(inputClass, "h-10")}
        />
        {join.error && <p className="text-sm text-destructive">{join.error.message}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={!text.trim() || join.isPending}>
            {join.isPending ? t`Joining…` : t`Join`}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** On the pending screen: the other communities this person belongs to, to go back to. */
export function OtherCommunities() {
  const mine = useQuery({ ...orpc.me.communities.queryOptions(), retry: false });
  const switching = useSwitchCommunity();
  const others = mine.data?.items.filter((c) => c.id !== mine.data.activeCommunityId) ?? [];
  if (others.length === 0) return null;
  return (
    <div className="space-y-2 rounded-xl border p-4 text-left">
      <p className="text-sm text-muted-foreground">
        <Trans>You're also a member of these communities</Trans>
      </p>
      {others.map((c) => (
        <button
          key={c.id}
          type="button"
          disabled={switching.isPending}
          onClick={() => switching.mutate(c.id)}
          className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2 text-sm hover:bg-muted"
        >
          <CommunityMark name={c.name} logoUrl={c.logoUrl} size={28} />
          <span className="flex-1 truncate text-left font-medium">{c.name}</span>
          <span className="shrink-0 text-meta text-muted-foreground">
            <Trans>Enter</Trans>
          </span>
        </button>
      ))}
    </div>
  );
}
