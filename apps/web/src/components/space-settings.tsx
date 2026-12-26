import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { LevelSelect } from "@/components/levels";
import { inputClass } from "@/components/post-dialogs";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { orpc } from "@/lib/api";
import { RSVP_MODE_LABELS } from "@/lib/events";
import { COMMENT_SORTS, POST_SORTS, type PostSort, type SpaceDetail, type Topic } from "@/lib/posts";
import { askToConfirm } from "@/components/ui/confirm-dialog";

const MAX_TOPICS = 10;

type Settings = SpaceDetail["postSettings"];
const TOGGLES: { key: keyof Settings; label: MessageDescriptor; hint?: MessageDescriptor }[] = [
  { key: "membersCanPost", label: msg`Members can post`, hint: msg`When off, this is an announcement space: only admins and moderators post, and members can still comment` },
  { key: "allowTitles", label: msg`Posts can have titles` },
  { key: "allowCover", label: msg`Posts can have a cover image` },
  { key: "excludeFromFeed", label: msg`Keep out of the home feed and digests`, hint: msg`Posts appear only in this space` },
  { key: "membersCanChooseSort", label: msg`Members can choose the sort order`, hint: msg`When off, members see the default sort (or the topic's default sort)` },
  { key: "topicRequired", label: msg`Posts must have a topic` },
];

/**
 * Space settings for posts: community admins change how the space works; admins and moderators of the
 * space manage its topics. Name, visibility and members stay on the admin spaces page.
 */
export function SpaceSettingsDialog({ space, isAdmin, open, onOpenChange }: { space: SpaceDetail; isAdmin: boolean; open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const { t } = useLingui();
  const [error, setError] = useState<string | null>(null);
  const update = useMutation(orpc.spaces.update.mutationOptions({ onSuccess: () => queryClient.invalidateQueries(), onError: (e) => setError(e.message) }));
  const s = space.postSettings;
  const save = (patch: Partial<Settings>) => update.mutate({ spaceId: space.id, postSettings: patch });

  if (space.type === "chat") {
    return (
      <Dialog open={open} onOpenChange={onOpenChange} title={t`Space settings`} className="w-[36rem]">
        {isAdmin && (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <h3 className="text-sm font-semibold">
                <Trans>Chat</Trans>
              </h3>
              <Link to="/admin/spaces" search={{ spaceId: space.id }} className="text-sm text-accent-foreground hover:underline">
                <Trans>Name, visibility and members</Trans>
              </Link>
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={space.chatSettings.historyVisibleToNewMembers}
                disabled={update.isPending}
                onChange={(e) => update.mutate({ spaceId: space.id, chatSettings: { historyVisibleToNewMembers: e.target.checked } })}
              />
              <span>
                <Trans>New members can see message history</Trans>
                <span className="block text-meta text-muted-foreground">
                  <Trans>When off, new members only see messages from after they joined; admins and moderators always see everything.</Trans>
                </span>
              </span>
            </label>
            <LevelSelect label={<Trans>Who can send messages (admins and moderators are not restricted)</Trans>} value={space.writeMinLevel} disabled={update.isPending} onChange={(level) => update.mutate({ spaceId: space.id, writeMinLevel: level })} />
            {error && <p className="text-sm text-destructive">{error}</p>}
          </section>
        )}
        <p className="text-meta text-muted-foreground">
          <Trans>Only admins and moderators can pin messages and use @everyone / @all / @space, and only in top-level messages, not in threads.</Trans>
        </p>
        <div className="flex justify-end">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            <Trans>Done</Trans>
          </Button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t`Space settings`} className="w-[36rem]">
      {isAdmin && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h3 className="text-sm font-semibold">
              <Trans>Posting</Trans>
            </h3>
            <Link to="/admin/spaces" search={{ spaceId: space.id }} className="text-sm text-accent-foreground hover:underline">
              <Trans>Name, visibility and members</Trans>
            </Link>
          </div>
          {TOGGLES.map((toggle) => (
            <label key={toggle.key} className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={s[toggle.key] as boolean} disabled={update.isPending} onChange={(e) => save({ [toggle.key]: e.target.checked })} />
              <span>
                {t(toggle.label)}
                {toggle.hint && <span className="block text-meta text-muted-foreground">{t(toggle.hint)}</span>}
              </span>
            </label>
          ))}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="text-muted-foreground">
                <Trans>Default post sort</Trans>
              </span>
              <select className={inputClass} value={s.defaultSort} onChange={(e) => save({ defaultSort: e.target.value as PostSort })}>
                {Object.entries(POST_SORTS).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-sm">
              <span className="text-muted-foreground">
                <Trans>Default comment sort</Trans>
              </span>
              <select className={inputClass} value={s.defaultCommentSort} onChange={(e) => save({ defaultCommentSort: e.target.value as Settings["defaultCommentSort"] })}>
                {Object.entries(COMMENT_SORTS).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {space.type === "events" && (
            <div className="space-y-1.5 text-sm">
              <span className="text-muted-foreground">
                <Trans>Who attends events in this space</Trans>
              </span>
              {(Object.keys(RSVP_MODE_LABELS) as (keyof typeof RSVP_MODE_LABELS)[]).map((mode) => (
                <label key={mode} className="flex items-start gap-2">
                  <input
                    type="radio"
                    className="mt-1"
                    name="rsvpMode"
                    checked={space.eventSettings.rsvpMode === mode}
                    disabled={update.isPending}
                    onChange={() => update.mutate({ spaceId: space.id, eventSettings: { rsvpMode: mode } })}
                  />
                  <span>
                    {RSVP_MODE_LABELS[mode].label}
                    <span className="block text-meta text-muted-foreground">{RSVP_MODE_LABELS[mode].hint}</span>
                  </span>
                </label>
              ))}
              <p className="text-meta text-muted-foreground">
                <Trans>Invitations go out only when an event is published; members who leave the space have their invitations and registrations withdrawn automatically.</Trans>
              </p>
            </div>
          )}
          <LevelSelect label={<Trans>Who can post (unlocked by level; admins and moderators are not restricted)</Trans>} value={space.writeMinLevel} disabled={update.isPending} onChange={(level) => update.mutate({ spaceId: space.id, writeMinLevel: level })} />
          {error && <p className="text-sm text-destructive">{error}</p>}
        </section>
      )}
      <TopicsSection spaceId={space.id} />
      <div className="flex justify-end">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          <Trans>Done</Trans>
        </Button>
      </div>
    </Dialog>
  );
}

function TopicsSection({ spaceId }: { spaceId: string }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const opts = { onSuccess: () => queryClient.invalidateQueries(), onError: (e: Error) => setError(e.message) };
  const topics = useQuery(orpc.topics.list.queryOptions({ input: { spaceId } }));
  const create = useMutation(orpc.topics.create.mutationOptions({ ...opts, onSuccess: () => (setName(""), queryClient.invalidateQueries()) }));
  const items = topics.data?.items ?? [];
  const { t } = useLingui();
  const max = MAX_TOPICS;
  return (
    <section className="space-y-3 border-t pt-4">
      <div>
        <h3 className="text-sm font-semibold">
          <Trans>Topics</Trans>
        </h3>
        <p className="text-meta text-muted-foreground">
          <Trans>Up to {max} per space and 5 per post. Before deleting a topic, move its posts to another topic.</Trans>
        </p>
      </div>
      <div className="divide-y rounded-xl border">
        {items.map((topic) => (
          <TopicRow key={topic.id} topic={topic} others={items.filter((x) => x.id !== topic.id)} onError={setError} />
        ))}
        {items.length === 0 && (
          <p className="p-3 text-sm text-muted-foreground">
            <Trans>No topics yet.</Trans>
          </p>
        )}
      </div>
      {items.length < MAX_TOPICS && (
        <div className="flex gap-2">
          <input aria-label={t`New topic name`} className={inputClass} placeholder={t`New topic name`} value={name} maxLength={50} onChange={(e) => setName(e.target.value)} />
          <Button className="shrink-0" disabled={!name.trim() || create.isPending} onClick={() => create.mutate({ spaceId, name })}>
            <Trans>Add</Trans>
          </Button>
        </div>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </section>
  );
}

function TopicRow({ topic, others, onError }: { topic: Topic; others: Topic[]; onError: (m: string) => void }) {
  const queryClient = useQueryClient();
  const opts = { onSuccess: () => queryClient.invalidateQueries(), onError: (e: Error) => onError(e.message) };
  const update = useMutation(orpc.topics.update.mutationOptions(opts));
  const remove = useMutation(orpc.topics.delete.mutationOptions(opts));
  const [moving, setMoving] = useState(false);
  const [moveTo, setMoveTo] = useState("");
  const { t } = useLingui();
  const topicName = topic.name;
  return (
    <div className="space-y-2 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 basis-32 truncate font-medium">
          {topic.name} <span className="text-meta font-normal text-muted-foreground">
            <Plural value={topic.postCount} one="# post" other="# posts" />
          </span>
        </span>
        <label className="flex items-center gap-1 text-meta text-muted-foreground">
          <input type="checkbox" checked={topic.adminOnly} onChange={(e) => update.mutate({ topicId: topic.id, adminOnly: e.target.checked })} />
          <Trans>Admins only</Trans>
        </label>
        <select
          className="rounded-lg border border-input bg-transparent px-1.5 py-1 text-meta"
          aria-label={t`Topic default sort`}
          value={topic.defaultSort ?? ""}
          onChange={(e) => update.mutate({ topicId: topic.id, defaultSort: (e.target.value || null) as PostSort | null })}
        >
          <option value="">{t`Same as the space`}</option>
          {Object.entries(POST_SORTS).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t`Delete topic`}
          onClick={async () => {
            if (topic.postCount > 0) return setMoving((v) => !v);
            if (await askToConfirm({ title: t`Delete the topic "${topicName}"?`, action: t`Delete topic` })) remove.mutate({ topicId: topic.id });
          }}
        >
          <Trash2 />
        </Button>
      </div>
      {moving && (
        <div className="flex flex-wrap items-center gap-2">
          <select className={inputClass} value={moveTo} onChange={(e) => setMoveTo(e.target.value)} aria-label={t`Move to topic`}>
            <option value="">{plural(topic.postCount, { one: "Move # post to…", other: "Move # posts to…" })}</option>
            {others.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
          <Button size="sm" variant="destructive" disabled={!moveTo || remove.isPending} onClick={() => remove.mutate({ topicId: topic.id, moveToTopicId: moveTo })}>
            <Trans>Move and delete</Trans>
          </Button>
        </div>
      )}
    </div>
  );
}
