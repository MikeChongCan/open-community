import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { joinTarget } from "@terminus/client";
import { CommunityMark } from "@/components/actor";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { inputClass } from "@/components/ui/input";
import { client, orpc } from "@/lib/api";
import { cn } from "@/lib/utils";

const ROLE_LABELS = { admin: "管理员", moderator: "版主", member: "成员" } as const;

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
      <Link to="/" className="flex h-11 min-w-0 items-center gap-2.5 rounded-md px-1 font-semibold" aria-label={`${name} 首页`}>
        {label}
      </Link>
    );
  }
  const target = communities.find((c) => c.id === switching.variables);
  const othersUnread = communities.some((c) => c.id !== mine.data?.activeCommunityId && c.hasUnread);
  return (
    <>
      <MenuPrimitive.Root>
        <MenuPrimitive.Trigger
          aria-label={`${name}，切换社区`}
          className="flex h-11 min-w-0 items-center gap-2.5 rounded-md px-1 font-semibold outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 data-popup-open:bg-muted"
        >
          {label}
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
          {othersUnread && <span role="img" aria-label="其他社区有新内容" className="size-2 shrink-0 rounded-full bg-primary" />}
        </MenuPrimitive.Trigger>
        <MenuPrimitive.Portal>
          <MenuPrimitive.Positioner className="z-50 outline-none" sideOffset={6} align="start">
            <MenuPrimitive.Popup className="max-h-[var(--available-height)] w-72 overflow-y-auto rounded-xl border bg-popover p-1 shadow-lg outline-none">
              <p className="px-2.5 pt-1.5 pb-1 text-xs text-muted-foreground">我的社区</p>
              {communities.map((c) => {
                const active = c.id === mine.data?.activeCommunityId;
                return (
                  <MenuPrimitive.Item
                    key={c.id}
                    onClick={() => !active && switching.mutate(c.id)}
                    className="flex min-h-11 cursor-default items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none data-highlighted:bg-accent"
                  >
                    <CommunityMark name={c.name} logoUrl={c.logoUrl} size={28} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{c.name}</span>
                      <span className="block text-xs text-muted-foreground">{c.status === "pending" ? "等待审批" : ROLE_LABELS[c.role]}</span>
                    </span>
                    {c.hasUnread && !active && <span role="img" aria-label="有新内容" className="size-2 shrink-0 rounded-full bg-primary" />}
                    {active && <Check className="size-4 shrink-0 text-primary" aria-label="当前社区" />}
                  </MenuPrimitive.Item>
                );
              })}
              <MenuPrimitive.Separator className="mx-1 my-1 h-px bg-border" />
              <MenuPrimitive.Item
                onClick={() => setJoining(true)}
                className="flex min-h-9 cursor-default items-center gap-2.5 rounded-lg px-2.5 text-sm outline-none select-none data-highlighted:bg-accent"
              >
                <Plus className="size-4 text-muted-foreground" /> 加入社区
              </MenuPrimitive.Item>
            </MenuPrimitive.Popup>
          </MenuPrimitive.Positioner>
        </MenuPrimitive.Portal>
      </MenuPrimitive.Root>
      <JoinCommunityDialog open={joining} onOpenChange={setJoining} />
      {switching.isPending && <SwitchingOverlay name={target?.name} />}
    </>
  );
}

function SwitchingOverlay({ name }: { name?: string }) {
  return (
    <div role="status" className="fixed inset-0 z-[60] flex items-center justify-center bg-background/80 backdrop-blur-sm">
      <p className="text-sm text-muted-foreground">正在进入{name ?? "社区"}…</p>
    </div>
  );
}

/** "加入社区": an invite link or code, or a community's link or slug; the community's own join rules apply. */
export function JoinCommunityDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const enter = useEnterCommunity();
  const [text, setText] = useState("");
  const join = useMutation({
    mutationFn: async () => {
      const target = joinTarget(text);
      if (!target) throw new Error("请输入邀请码，或社区的链接");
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
    <Dialog open={open} onOpenChange={onOpenChange} title="加入社区" description="输入邀请码或邀请链接，也可以输入社区的链接或标识。">
      <form onSubmit={submit} className="space-y-3">
        <input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="例如 https://…/invite/… 或 book-club"
          aria-label="邀请码或社区链接"
          className={cn(inputClass, "h-10")}
        />
        {join.error && <p className="text-sm text-destructive">{join.error.message}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="submit" disabled={!text.trim() || join.isPending}>
            {join.isPending ? "正在加入…" : "加入"}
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
      <p className="text-sm text-muted-foreground">你也是这些社区的成员</p>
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
          <span className="text-xs text-muted-foreground">进入</span>
        </button>
      ))}
    </div>
  );
}
