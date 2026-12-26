import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Trans, useLingui } from "@lingui/react/macro";
import { NOTIFICATION_CATEGORY_LABELS, type Client } from "@terminus/client";
import { aggregate, NotificationMatrix, type Channel, type MatrixRow } from "@/components/notification-matrix";
import { orpc } from "@/lib/api";
import { newsletter, newsletterKeys } from "@/lib/newsletter";
import { Skeleton, QueryState } from "@/components/ui/states";

type Prefs = Awaited<ReturnType<Client["notifications"]["preferences"]>>;
type Update = Parameters<Client["notifications"]["updatePreferences"]>[0];

export const Route = createFileRoute("/_app/settings/notifications")({ component: NotificationSettings });

/**
 * Notification settings (design: personal settings, notification matrix): categories and joined spaces × in-app / email / push, apply to all spaces
 * or a space group, turn everything off, and the two digest emails. System rows are locked on.
 */
function NotificationSettings() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const prefs = useQuery(orpc.notifications.preferences.queryOptions());
  const update = useMutation(
    orpc.notifications.updatePreferences.mutationOptions({
      onSuccess: (data) => queryClient.setQueryData(orpc.notifications.preferences.queryKey(), data),
    }),
  );
  const p = prefs.data;
  if (!p) return <QueryState query={prefs} skeleton={<Skeleton className="h-40 rounded-xl" />} />;
  const save = (input: Update) => update.mutate(input);

  const categoryRows: MatrixRow[] = p.categories.map((c) => ({
    key: c.category,
    label: NOTIFICATION_CATEGORY_LABELS[c.category].label,
    description: NOTIFICATION_CATEGORY_LABELS[c.category].description,
    value: c,
    locked: c.mandatory ? ["inApp", "email"] : undefined,
  }));
  const spacesIn = (groupId?: string | null) => p.spaces.filter((s) => groupId === undefined || s.groupId === groupId);
  const groupRow = (key: string, label: string, spaces: Prefs["spaces"], emphasis = false): MatrixRow => ({
    key,
    label,
    emphasis,
    ...aggregate(spaces),
  });
  const spaceRows: MatrixRow[] = [
    groupRow("all", t`Apply to all spaces`, p.spaces, true),
    ...p.spaceGroups.map(({ id, name }) => groupRow(`group:${id}`, t`Space group: ${name}`, spacesIn(id), true)),
    ...p.spaces.map((s) => ({ key: s.spaceId, label: `${s.emoji ?? "#"} ${s.name}`, value: s, note: s.custom ? undefined : t({ message: "Default", comment: "This space uses the default notification settings" }) })),
  ];
  // One channel for several spaces at once (all, or a group): only that channel changes.
  const onSpace = (row: MatrixRow, channel: Channel, value: boolean) => {
    const targets = row.key === "all" ? p.spaces : row.key.startsWith("group:") ? spacesIn(row.key.slice(6)) : p.spaces.filter((s) => s.spaceId === row.key);
    save({ spaces: targets.map((s) => ({ spaceId: s.spaceId, [channel]: value })) });
  };

  const toggle = (key: "allOff" | "emailUnsubscribed" | "dailySummary" | "weeklyDigest", label: string, note: string) => (
    <label className="flex items-start gap-3 text-sm">
      <input type="checkbox" className="mt-1 size-4 accent-primary" checked={p[key]} disabled={update.isPending} onChange={(e) => save({ [key]: e.target.checked })} />
      <span>
        {label}
        <span className="block text-meta text-muted-foreground">{note}</span>
      </span>
    </label>
  );

  return (
    <div className="space-y-8">
      <div>
        <Link to="/notifications" search={{ tab: undefined }} className="text-sm text-muted-foreground hover:underline">
          ← <Trans>Notifications</Trans>
        </Link>
        <h1 className="mt-2 font-sans font-semibold text-title">
          <Trans>Notification settings</Trans>
        </h1>
      </div>

      <section className="space-y-3">
        {toggle(
          "allOff",
          t`Turn all off`,
          t`Stop all optional notifications. System notifications (review results, join decisions, posts you follow, and so on) still appear in the app and are emailed.`,
        )}
        {toggle("emailUnsubscribed", t`No optional emails`, t`The one-click unsubscribe link in emails turns this on.`)}
      </section>

      <section className={`space-y-3 ${p.allOff ? "opacity-60" : ""}`}>
        <h2 className="text-body font-semibold">
          <Trans>Notification types</Trans>
        </h2>
        <NotificationMatrix rows={categoryRows} disabled={update.isPending || p.allOff} onChange={(row, c, v) => save({ categories: [{ category: row.key as Prefs["categories"][number]["category"], [c]: v }] })} />
      </section>

      <section className={`space-y-3 ${p.allOff ? "opacity-60" : ""}`}>
        <h2 className="text-body font-semibold">
          <Trans>New posts</Trans>
        </h2>
        {p.spaces.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <Trans>After you join spaces, choose here which spaces notify you about new posts.</Trans>
          </p>
        ) : (
          <NotificationMatrix rows={spaceRows} disabled={update.isPending || p.allOff} onChange={onSpace} />
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">
          <Trans>Email digests</Trans>
        </h2>
        {toggle("dailySummary", t`Daily unread summary`, t`Likes, comments and mentions you missed the day before. Not sent when there is nothing unread.`)}
        {toggle(
          "weeklyDigest",
          t`Weekly highlights`,
          t`This week's top posts, top comments, events and new members in your spaces. Not sent when there are fewer than 2 new posts that week.`,
        )}
      </section>
      <NewsletterToggle />
      <CommunityAgents />
      {update.error && <p className="text-sm text-destructive">{update.error.message}</p>}
    </div>
  );
}

/** The community newsletter (the optional mailing list module): hidden when this deployment has none. */
function NewsletterToggle() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: newsletterKeys.status, queryFn: () => newsletter.status(), retry: false, staleTime: 5 * 60_000 });
  const change = useMutation({
    mutationFn: (subscribed: boolean): Promise<{ subscribed: boolean }> => (subscribed ? newsletter.subscribe() : newsletter.unsubscribe()),
    onSuccess: (data) => queryClient.setQueryData(newsletterKeys.status, data),
  });
  if (!status.data) return null;
  return (
    <section className="space-y-3">
      <h2 className="text-body font-semibold">
        <Trans>Newsletter</Trans>
      </h2>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-1 size-4 accent-primary"
          checked={status.data.subscribed}
          disabled={change.isPending}
          onChange={(e) => change.mutate(e.target.checked)}
        />
        <span>
          {t`Get the community newsletter`}
          <span className="block text-meta text-muted-foreground">{t`Occasional emails from the admins. Every newsletter has a one-click unsubscribe link.`}</span>
        </span>
      </label>
      {change.error && <p className="text-sm text-destructive">{change.error.message}</p>}
    </section>
  );
}

/** Community Agents (design v0.4 personal settings): what the community's agents do for me, and whether they may message me first. */
function CommunityAgents() {
  const { t } = useLingui();
  const dm = useQuery(orpc.chat.settings.queryOptions());
  const assistant = useQuery({ ...orpc.assistant.get.queryOptions(), retry: false });
  const agentName = assistant.data?.agent.displayName ?? "";
  const ownerName = assistant.data?.owner?.displayName;
  const assistantNote = !assistant.data
    ? null
    : ownerName
      ? t`Answers in Ask AI come from ${agentName}, which only cites content you can see. If an answer does not help, you can pass it to the owner, ${ownerName}.`
      : t`Answers in Ask AI come from ${agentName}, which only cites content you can see. If an answer does not help, you can pass it to the owner.`;
  return (
    <section className="space-y-3">
      <h2 className="text-body font-semibold">
        <Trans>Community Agents</Trans>
      </h2>
      <p className="text-sm text-muted-foreground">
        <Trans>Admins connect and configure community Agents. Each one has an owner, and everything it does is logged.</Trans>
        {assistantNote && ` ${assistantNote}`}
      </p>
      {dm.data && (
        <p className="text-sm">
          <Trans>Agents messaging me first:</Trans>{" "}
          <span className="font-medium">{dm.data.allowAgentDms ? t`Allowed` : t`Only Agents I have contacted`}</span>
          <Link to="/settings/messages" className="ml-2 text-accent-foreground hover:underline">
            <Trans>Change</Trans>
          </Link>
        </p>
      )}
    </section>
  );
}
