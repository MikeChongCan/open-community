import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { TopicChips } from "@/components/topic-picker";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { RichTextEditor } from "@/components/editor";
import { ImageUploadField } from "@/components/uploads";
import { orpc } from "@/lib/api";
import { postsChanged } from "@/lib/refresh";
import { fromLocalInput, toLocalInput, type Post } from "@/lib/posts";
import { isEmptyDoc, type Doc } from "@/lib/richtext";
import { inputClass } from "@/components/ui/input";

export { inputClass } from "@/components/ui/input";

type DialogProps = { post: Post; open: boolean; onOpenChange: (open: boolean) => void };

function useSaved(onOpenChange: (open: boolean) => void) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  return {
    error,
    opts: {
      onSuccess: () => {
        void postsChanged(queryClient);
        onOpenChange(false);
      },
      onError: (e: Error) => setError(e.message),
    },
  };
}

function Actions({ onCancel, onSave, disabled, label }: { onCancel: () => void; onSave: () => void; disabled?: boolean; label?: string }) {
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="ghost" onClick={onCancel}>
        <Trans>Cancel</Trans>
      </Button>
      <Button onClick={onSave} disabled={disabled}>
        {label ?? <Trans>Save</Trans>}
      </Button>
    </div>
  );
}

/** Authors and moderators edit a post: title, text, cover, topics (as the space allows). */
export function EditPostDialog({ post, open, onOpenChange }: DialogProps) {
  const space = useQuery({ ...orpc.spaces.get.queryOptions({ input: { spaceId: post.spaceId } }), enabled: open });
  const topics = useQuery({ ...orpc.topics.list.queryOptions({ input: { spaceId: post.spaceId } }), enabled: open });
  const [title, setTitle] = useState(post.title ?? "");
  const [body, setBody] = useState<Doc>(post.body);
  const [uploading, setUploading] = useState(false);
  const [coverUrl, setCoverUrl] = useState(post.coverUrl ?? "");
  const [topicIds, setTopicIds] = useState(post.topics.map((t) => t.id));
  const { error, opts } = useSaved(onOpenChange);
  const update = useMutation(orpc.posts.update.mutationOptions(opts));
  const settings = space.data?.postSettings;
  const { t } = useLingui();
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t`Edit post`} className="w-[40rem]">
      {settings?.allowTitles !== false && <input aria-label={t`Title`} className={inputClass} placeholder={t`Title`} value={title} onChange={(e) => setTitle(e.target.value)} />}
      <RichTextEditor
        value={post.body}
        onChange={setBody}
        onUploadingChange={setUploading}
        label={t`Body`}
        uploads={{ image: { purpose: "post_image", spaceId: post.spaceId }, file: { purpose: "post_attachment", spaceId: post.spaceId } }}
        contentClassName="min-h-40"
      />
      {settings?.allowCover && <ImageUploadField value={coverUrl} onChange={setCoverUrl} target={{ purpose: "post_cover", spaceId: post.spaceId }} shape="wide" />}
      {!!topics.data?.items.length && (
        <TopicChips topics={topics.data.items} selected={topicIds} onChange={setTopicIds} multiple canUseAdminOnly={post.canModerate} />
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Actions
        onCancel={() => onOpenChange(false)}
        disabled={update.isPending || uploading || (isEmptyDoc(body) && !title.trim())}
        onSave={() =>
          update.mutate({
            postId: post.id,
            ...(settings?.allowTitles !== false ? { title: title.trim() || null } : {}),
            body,
            ...(settings?.allowCover ? { coverUrl: coverUrl.trim() || null } : {}),
            topicIds,
          })
        }
      />
    </Dialog>
  );
}

/** Moves a post with its comments and reactions; it takes topics of the new space. */
export function MovePostDialog({ post, open, onOpenChange }: DialogProps) {
  const sidebar = useQuery({ ...orpc.spaces.list.queryOptions(), enabled: open });
  const [spaceId, setSpaceId] = useState("");
  const [topicIds, setTopicIds] = useState<string[]>([]);
  const topics = useQuery({ ...orpc.topics.list.queryOptions({ input: { spaceId } }), enabled: open && !!spaceId });
  const { error, opts } = useSaved(onOpenChange);
  const move = useMutation(orpc.posts.move.mutationOptions(opts));
  const targets = sidebar.data?.spaces.filter((s) => s.id !== post.spaceId && (s.type === "posts" || s.type === "events")) ?? [];
  const { t } = useLingui();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t`Move to another space`}
      description={t`Comments and reactions move with it. Topics belong to a space, so choose them again in the new space.`}
    >
      <select
        className={inputClass}
        value={spaceId}
        aria-label={t`Destination space`}
        onChange={(e) => {
          setSpaceId(e.target.value);
          setTopicIds([]);
        }}
      >
        <option value="">{t`Choose a space`}</option>
        {targets.map((s) => (
          <option key={s.id} value={s.id}>
            {s.emoji ?? "#"} {s.name}
          </option>
        ))}
      </select>
      {!!topics.data?.items.length && <TopicChips topics={topics.data.items} selected={topicIds} onChange={setTopicIds} multiple canUseAdminOnly />}
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Actions onCancel={() => onOpenChange(false)} disabled={!spaceId || move.isPending} label={t`Move`} onSave={() => move.mutate({ postId: post.id, spaceId, topicIds })} />
    </Dialog>
  );
}

/**
 * "Change author and publish time" (design: post more-menu board). Used when migrating content: the new author joins
 * the space if needed and is only told when asked; a backfilled time does not bring the post back up.
 */
export function AuthorTimeDialog({ post, open, onOpenChange }: DialogProps) {
  const people = useQuery({ ...orpc.members.list.queryOptions({ input: { limit: 100 } }), enabled: open, retry: false });
  // Space moderators who cannot list the whole community pick from the space's members.
  const spaceMembers = useQuery({ ...orpc.spaces.members.queryOptions({ input: { spaceId: post.spaceId, limit: 100 } }), enabled: open && people.isError });
  // Only people who can be authors: members (and invited ones, for migrations), not applicants or banned members.
  const options = (people.data?.items.filter((m) => m.state === "active" || m.state === "invited") ?? spaceMembers.data?.items ?? []).map((m) => m.actor);
  const [authorId, setAuthorId] = useState(post.author?.id ?? "");
  const [time, setTime] = useState(post.publishedAt ? toLocalInput(post.publishedAt) : "");
  const [notifyAuthor, setNotifyAuthor] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const changeAuthor = useMutation(orpc.posts.changeAuthor.mutationOptions());
  const moderate = useMutation(orpc.posts.moderate.mutationOptions());
  const published = post.status === "published";
  const save = async () => {
    setError(null);
    try {
      if (authorId !== (post.author?.id ?? "")) await changeAuthor.mutateAsync({ postId: post.id, authorId, notifyAuthor });
      if (published && time && time !== toLocalInput(post.publishedAt!)) await moderate.mutateAsync({ postId: post.id, publishedAt: fromLocalInput(time) });
      await postsChanged(queryClient);
      onOpenChange(false);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const authorOptions = !post.author || options.some((a) => a.id === post.author?.id) ? options : [post.author, ...options];
  const { t } = useLingui();
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t`Change author and publish time`}>
      <label className="space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Author</Trans>
        </span>
        <select className={inputClass} value={authorId} onChange={(e) => setAuthorId(e.target.value)}>
          {authorOptions.map((a) => (
            <option key={a.id} value={a.id}>
              {a.displayName} @{a.handle}
              {a.kind === "agent" ? ` ${t`(Agent)`}` : ""}
            </option>
          ))}
        </select>
      </label>
      {published && (
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">
            <Trans>Publish time</Trans>
          </span>
          <input type="datetime-local" className={inputClass} value={time} max={toLocalInput(new Date())} onChange={(e) => setTime(e.target.value)} />
        </label>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={notifyAuthor} onChange={(e) => setNotifyAuthor(e.target.checked)} />
        <Trans>Notify the new author (off by default, so migrations don't disturb anyone)</Trans>
      </label>
      <p className="text-meta text-muted-foreground">
        <Trans>Changes are recorded in the activity log. A backfilled time won't bring the post back to the top of the feed. If the new author isn't in the space, they join it automatically.</Trans>
      </p>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Actions onCancel={() => onOpenChange(false)} disabled={changeAuthor.isPending || moderate.isPending} onSave={() => void save()} />
    </Dialog>
  );
}

/** A custom slug (the post's address within its space). */
export function SlugDialog({ post, open, onOpenChange }: DialogProps) {
  const [slug, setSlug] = useState(post.slug);
  const { error, opts } = useSaved(onOpenChange);
  const moderate = useMutation(orpc.posts.moderate.mutationOptions(opts));
  const { t } = useLingui();
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t`Custom link`} description={t`It must be unique within the space. When migrating, you can enter the original address.`}>
      <input className={inputClass} value={slug} onChange={(e) => setSlug(e.target.value)} aria-label={t`Link`} />
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Actions onCancel={() => onOpenChange(false)} disabled={!slug.trim() || moderate.isPending} onSave={() => moderate.mutate({ postId: post.id, slug })} />
    </Dialog>
  );
}
