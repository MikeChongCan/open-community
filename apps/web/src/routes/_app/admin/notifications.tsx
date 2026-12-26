import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { NOTIFICATION_CATEGORY_LABELS, type Client } from "@terminus/client";
import { Bot } from "lucide-react";
import { useEffect, useState } from "react";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { intlTag } from "@terminus/client";
import { Field } from "@/components/ui/field";
import { NotificationMatrix, type MatrixRow } from "@/components/notification-matrix";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { Skeleton, QueryState } from "@/components/ui/states";
import { AgentBadge } from "@/components/actor";
import { askToConfirm } from "@/components/ui/confirm-dialog";

type Tab = "defaults" | "digest";
type Defaults = Awaited<ReturnType<Client["notifications"]["defaults"]>>;
type Category = Defaults["categories"][number]["category"];

export const Route = createFileRoute("/_app/admin/notifications")({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab } => ({ tab: search.tab === "digest" ? "digest" : undefined }),
  component: AdminNotifications,
});

/** Admin: notification defaults for new members (with reset per space), and the weekly digest. */
function AdminNotifications() {
  const { t } = useLingui();
  const { tab = "defaults" } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-sans font-semibold text-title">
          <Trans>Notifications and digest</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>Default notification settings for new members, and the weekly digest email.</Trans>
        </p>
      </div>
      <div className="flex flex-wrap gap-1">
        {(["defaults", "digest"] as const).map((key) => (
          <Button key={key} size="sm" variant={tab === key ? "selected" : "ghost"} onClick={() => navigate({ search: { tab: key === "defaults" ? undefined : key } })}>
            {key === "defaults" ? t`Defaults` : t`Weekly digest`}
          </Button>
        ))}
      </div>
      {tab === "defaults" ? <DefaultsPanel /> : <DigestPanel />}
    </div>
  );
}

function DefaultsPanel() {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const defaults = useQuery(orpc.notifications.defaults.queryOptions());
  const onSuccess = (data: Defaults) => queryClient.setQueryData(orpc.notifications.defaults.queryKey(), data);
  const update = useMutation(orpc.notifications.updateDefaults.mutationOptions({ onSuccess }));
  const reset = useMutation(orpc.notifications.resetSpace.mutationOptions());
  const [resetDone, setResetDone] = useState<{ spaceId: string; count: number } | null>(null);
  const d = defaults.data;
  if (!d) return <QueryState query={defaults} skeleton={<Skeleton className="h-40 rounded-xl" />} />;
  const note = (custom: boolean) => (custom ? t`Customized` : t`Built-in default`);

  const categoryRows: MatrixRow[] = d.categories.map((c) => ({
    key: c.category,
    label: c.category === "new_posts" ? t`New posts (all spaces)` : NOTIFICATION_CATEGORY_LABELS[c.category].label,
    description: NOTIFICATION_CATEGORY_LABELS[c.category].description,
    value: c,
    locked: c.mandatory ? ["inApp", "email"] : undefined,
    note: note(c.custom),
  }));
  const spaceRows: MatrixRow[] = d.spaces.map((s) => ({
    key: s.spaceId,
    label: `${s.emoji ?? "#"} ${s.name}`,
    value: s,
    note: s.custom ? t`Customized` : t`Same as "New posts"`,
    description: (
      <button
        type="button"
        className="text-meta text-accent-foreground hover:underline disabled:opacity-50"
        disabled={reset.isPending}
        onClick={async () => {
          const name = s.name;
          if (!(await askToConfirm({ title: t`Reset every member's new-post settings in "${name}" to the default?`, description: t`Members' own choices will be cleared.`, action: t`Reset settings` }))) return;
          reset.mutate({ spaceId: s.spaceId }, { onSuccess: (r) => setResetDone({ spaceId: s.spaceId, count: r.reset }) });
        }}
      >
        {resetDone?.spaceId === s.spaceId ? <Plural value={resetDone.count} one="Reset # member" other="Reset # members" /> : t`Reset members to default`}
      </button>
    ),
  }));
  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <h2 className="text-body font-semibold">
          <Trans>Notification types</Trans>
        </h2>
        <p className="text-meta text-muted-foreground">
          <Trans>Applies to new members and to members who never changed this setting. In-app and email for system notifications can't be turned off.</Trans>
        </p>
        <NotificationMatrix
          rows={categoryRows}
          disabled={update.isPending}
          onChange={(row, c, v) => {
            const current = d.categories.find((x) => x.category === row.key)!;
            update.mutate({ categories: [{ category: row.key as Category, inApp: current.inApp, email: current.email, push: current.push, [c]: v }] });
          }}
        />
      </section>
      <section className="space-y-3">
        <h2 className="text-body font-semibold">
          <Trans>New posts by space</Trans>
        </h2>
        <NotificationMatrix
          rows={spaceRows}
          disabled={update.isPending}
          onChange={(row, c, v) => {
            const current = d.spaces.find((x) => x.spaceId === row.key)!;
            update.mutate({ spaces: [{ spaceId: row.key, inApp: current.inApp, email: current.email, push: current.push, [c]: v }] });
          }}
        />
      </section>
      {(update.error || reset.error) && <p className="text-sm text-destructive">{(update.error ?? reset.error)!.message}</p>}
    </div>
  );
}

const SECTIONS = { hotPosts: msg`Top posts`, hotComments: msg`Top comments`, events: msg`Events`, newMembers: msg`New members`, stats: msg`This week's stats` } as const;

function DigestPanel() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const settings = useQuery(orpc.notifications.digestSettings.queryOptions());
  const preview = useQuery(orpc.notifications.digestPreview.queryOptions({ input: {} }));
  const update = useMutation(
    orpc.notifications.updateDigestSettings.mutationOptions({
      onSuccess: (data) => {
        queryClient.setQueryData(orpc.notifications.digestSettings.queryKey(), data);
        queryClient.invalidateQueries({ queryKey: orpc.notifications.digestPreview.key() });
      },
    }),
  );
  const [title, setTitle] = useState("");
  const [intro, setIntro] = useState("");
  const s = settings.data;
  useEffect(() => {
    if (s) {
      setTitle(s.title);
      setIntro(s.intro);
    }
  }, [s]);
  if (!s) return <QueryState query={settings} skeleton={<Skeleton className="h-40 rounded-xl" />} />;
  const p = preview.data;
  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-1 size-4 accent-primary" checked={s.enabled} disabled={update.isPending} onChange={(e) => update.mutate({ enabled: e.target.checked })} />
          <span>
            <Trans>Send the weekly digest</Trans>
            <span className="block text-meta text-muted-foreground">
              <DigestRules minPosts={s.rules.minNewPosts} />
            </span>
          </span>
        </label>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">
          <Trans>Title and intro</Trans>
        </h2>
        <Field label={t`Title`}>
          <input className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label={t`Intro`}>
          <textarea
            className="min-h-24 w-full rounded-lg border border-input bg-background p-3 text-sm"
            placeholder={t`Write a few opening lines for this week (the digest Agent can draft them)`}
            value={intro}
            maxLength={2000}
            onChange={(e) => setIntro(e.target.value)}
          />
        </Field>
        {s.introBy && (
          <p className="flex items-center gap-1 text-meta text-muted-foreground">
            {s.introBy.kind === "agent" && <Bot className="size-3.5 shrink-0" />}
            <IntroBy name={s.introBy.displayName} />
            {s.introBy.kind === "agent" && (
              <AgentBadge />
            )}
          </p>
        )}
        <Button size="sm" disabled={update.isPending || (title === s.title && intro === s.intro)} onClick={() => update.mutate({ title, intro })}>
          <Trans>Save</Trans>
        </Button>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">
          <Trans>Sections</Trans>
        </h2>
        <div className="grid gap-2 sm:grid-cols-2">
          {(Object.keys(SECTIONS) as (keyof typeof SECTIONS)[]).map((k) => (
            <label key={k} className="flex items-center gap-3 text-sm">
              <input type="checkbox" className="size-4 accent-primary" checked={s.sections[k]} disabled={update.isPending} onChange={(e) => update.mutate({ sections: { [k]: e.target.checked } })} />
              {t(SECTIONS[k])}
            </label>
          ))}
        </div>
        <p className="text-meta text-muted-foreground">
          <ScoreRule commentWeight={s.rules.commentWeight} likeWeight={s.rules.likeWeight} pinnedBoost={s.rules.pinnedBoost} />
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">
          <Trans>Preview (based on your spaces)</Trans>
        </h2>
        {p && (
          <div className="space-y-4 rounded-xl border px-4 py-5 sm:px-7 sm:py-6">
            {p.skipped && (
              <p className="rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground">
                {p.skipped === "not_enough_posts" ? (
                  <Plural value={p.newPostCount} one="Your spaces have only # new post this week, so you won't get this issue." other="Your spaces have only # new posts this week, so you won't get this issue." />
                ) : p.skipped === "disabled" ? (
                  t`The weekly digest is off.`
                ) : (
                  t`You won't get this issue.`
                )}
              </p>
            )}
            <h3 className="font-sans font-semibold text-title-sm">{p.title}</h3>
            {p.intro && <p className="text-body whitespace-pre-wrap">{p.intro}</p>}
            {p.hotPosts && p.hotPosts.length > 0 && (
              <ol className="space-y-2">
                {p.hotPosts.map((post) => (
                  <li key={post.id} className="text-sm">
                    <span className="font-medium">{post.title ?? post.excerpt}</span>
                    <span className="block text-meta text-muted-foreground">
                      <PostStats space={post.spaceName} comments={post.comments} likes={post.likes} pinned={post.pinned} score={post.score} />
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {p.hotComments && p.hotComments.length > 0 && (
              <div className="space-y-1 text-sm">
                <p className="font-medium">
                  <Trans>Top comments</Trans>
                </p>
                {p.hotComments.map((c) => (
                  <p key={c.id} className="text-muted-foreground">
                    <TopComment name={c.author?.displayName ?? t`Member`} excerpt={c.excerpt} likes={c.likes} />
                  </p>
                ))}
              </div>
            )}
            {p.newMembers && p.newMembers.count > 0 && (
              <p className="text-sm">
                <NewMembers names={p.newMembers.people.map((m) => m.displayName)} count={p.newMembers.count} />
              </p>
            )}
            {p.stats && (
              <p className="text-meta text-muted-foreground">
                <WeekStats posts={p.stats.newPosts} comments={p.stats.newComments} members={p.stats.newMembers} />
              </p>
            )}
          </div>
        )}
      </section>
      {update.error && <p className="text-sm text-destructive">{update.error.message}</p>}
    </div>
  );
}

function DigestRules({ minPosts }: { minPosts: number }) {
  return (
    <Plural
      value={minPosts}
      one="Sent every Monday, personalized to each member's spaces. Members with fewer than # new post in 7 days, members still onboarding, and members who opted out don't get it."
      other="Sent every Monday, personalized to each member's spaces. Members with fewer than # new posts in 7 days, members still onboarding, and members who opted out don't get it."
    />
  );
}

function IntroBy({ name }: { name: string }) {
  return <Trans>Intro written by {name}</Trans>;
}

/** The top-post score formula, e.g. "Top post score = 3 × comments + likes, pinned posts +5." */
function ScoreRule({ commentWeight, likeWeight, pinnedBoost }: { commentWeight: number; likeWeight: number; pinnedBoost: number }) {
  return likeWeight === 1 ? (
    <Trans>Top post score = {commentWeight} × comments + likes, pinned posts +{pinnedBoost}. Spaces and posts kept out of the feed don't appear in the digest.</Trans>
  ) : (
    <Trans>
      Top post score = {commentWeight} × comments + {likeWeight} × likes, pinned posts +{pinnedBoost}. Spaces and posts kept out of the feed don't appear in the digest.
    </Trans>
  );
}

function PostStats({ space, comments, likes, pinned, score }: { space: string; comments: number; likes: number | null; pinned: boolean; score: number }) {
  return (
    <>
      {space} · <Plural value={comments} one="# comment" other="# comments" />
      {likes === null ? null : <> · <Plural value={likes} one="# like" other="# likes" /></>}
      {pinned ? <> · <Trans context="status">Pinned</Trans></> : null} · <Trans>Score {score}</Trans>
    </>
  );
}

function TopComment({ name, excerpt, likes }: { name: string; excerpt: string; likes: number }) {
  return (
    <Trans>
      {name}: {excerpt} (<Plural value={likes} one="# like" other="# likes" />)
    </Trans>
  );
}

function NewMembers({ names, count }: { names: string[]; count: number }) {
  const list = new Intl.ListFormat(intlTag(), { type: "unit", style: "short" }).format(names);
  return count > names.length ? <Trans>New members: {list} and more ({count} in total)</Trans> : <Trans>New members: {list}</Trans>;
}

function WeekStats({ posts, comments, members }: { posts: number; comments: number; members: number }) {
  return (
    <>
      <Plural value={posts} one="# new post this week" other="# new posts this week" /> · <Plural value={comments} one="# comment" other="# comments" /> ·{" "}
      <Plural value={members} one="# new member" other="# new members" />
    </>
  );
}
