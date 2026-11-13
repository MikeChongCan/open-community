import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart3, CalendarClock } from "lucide-react";
import { useRef, useState } from "react";
import { RichTextEditor, type RichTextEditorHandle } from "@/components/editor";
import { levelUnlockText } from "@/components/levels";
import { emptyPoll, PollEditor, pollInput, type PollDraft } from "@/components/poll";
import { TopicChips } from "@/components/topic-picker";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ImageUploadField } from "@/components/uploads";
import { cn } from "@/lib/utils";
import { orpc } from "@/lib/api";
import { formatTime, fromLocalInput, toLocalInput, type SpaceDetail } from "@/lib/posts";
import { EMPTY_DOC, isEmptyDoc, type Doc } from "@/lib/richtext";

/**
 * The post composer: the rich-text editor (headings, lists, links, @mentions, emoji; images and files are uploaded
 * right away, also when pasted or dropped). Follows the space's settings (title, cover, topics). Members publish
 * right away; admins and moderators can also save a draft or schedule the post.
 */
export function Composer({ space, onPosted, className }: { space: SpaceDetail; onPosted?: () => void; className?: string }) {
  const queryClient = useQueryClient();
  const settings = space.postSettings;
  const topics = useQuery(orpc.topics.list.queryOptions({ input: { spaceId: space.id } }));
  const [title, setTitle] = useState("");
  const [body, setBody] = useState<Doc>(EMPTY_DOC);
  const [uploading, setUploading] = useState(false);
  const editor = useRef<RichTextEditorHandle>(null);
  const [coverUrl, setCoverUrl] = useState("");
  const [topicIds, setTopicIds] = useState<string[]>([]);
  const [scheduling, setScheduling] = useState(false);
  const [publishAt, setPublishAt] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [poll, setPoll] = useState<PollDraft | null>(null);
  const create = useMutation(
    orpc.posts.create.mutationOptions({
      onSuccess: (post) => {
        setTitle("");
        setBody(EMPTY_DOC);
        editor.current?.clear();
        setCoverUrl("");
        setTopicIds([]);
        setScheduling(false);
        setPublishAt("");
        setPoll(null);
        setNotice(post.status === "draft" ? "已存为草稿，在「草稿与定时」里可以继续编辑和发布。" : post.status === "scheduled" ? `将在 ${formatTime(post.publishedAt!)} 发布。` : null);
        queryClient.invalidateQueries();
        onPosted?.();
      },
    }),
  );
  const items = topics.data?.items ?? [];
  const needsTopic = settings.topicRequired && items.length > 0 && topicIds.length === 0;
  const pollData = poll ? pollInput(poll) : null;
  // A started poll must be complete (a question and two options) before publishing.
  const pollIncomplete = !!poll && !pollData;
  const hasContent = !isEmptyDoc(body) && !uploading;
  // The time picker's minimum does not stop a typed time; a past one would be refused by the server anyway.
  const publishAtPast = !!publishAt && new Date(fromLocalInput(publishAt)).getTime() <= Date.now();
  const submit = (extra: { draft?: boolean; publishAt?: string } = {}) =>
    create.mutate({
      spaceId: space.id,
      title: settings.allowTitles ? title.trim() || undefined : undefined,
      body,
      coverUrl: settings.allowCover && coverUrl.trim() ? coverUrl.trim() : undefined,
      topicIds,
      poll: pollData ?? undefined,
      ...extra,
    });

  return (
    <div className={cn("space-y-3 rounded-2xl border bg-card p-5", className)}>
      {settings.allowTitles && (
        <input className="w-full bg-transparent font-heading text-h2 outline-none" placeholder="标题（可选）" value={title} onChange={(e) => setTitle(e.target.value)} />
      )}
      <RichTextEditor
        ref={editor}
        bare
        label="正文"
        onChange={setBody}
        onUploadingChange={setUploading}
        uploads={{ image: { purpose: "post_image", spaceId: space.id }, file: { purpose: "post_attachment", spaceId: space.id } }}
        contentClassName="min-h-24"
      />
      {settings.allowCover && (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">封面（可选）</p>
          <ImageUploadField value={coverUrl} onChange={setCoverUrl} target={{ purpose: "post_cover", spaceId: space.id }} shape="wide" hint="建议 2:1，最大 10 MB" />
        </div>
      )}
      {items.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">话题{settings.topicRequired ? "（必选）" : ""}，最多 5 个</p>
          <TopicChips topics={items} selected={topicIds} onChange={setTopicIds} multiple canUseAdminOnly={space.canModerate} />
        </div>
      )}
      {poll && <PollEditor value={poll} onChange={setPoll} onRemove={() => setPoll(null)} />}
      {scheduling && (
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">发布时间</span>
          <input
            type="datetime-local"
            className="rounded-lg border border-input bg-transparent px-2 py-1 text-sm"
            min={toLocalInput(new Date())}
            value={publishAt}
            onChange={(e) => setPublishAt(e.target.value)}
          />
          {publishAtPast && <span className="text-destructive">这个时间已经过去了，请选一个以后的时间</span>}
        </label>
      )}
      {create.error && <p className="text-sm text-destructive">{create.error.message}</p>}
      {notice && <p className="text-sm text-muted-foreground">{notice}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!poll && (
          <Button size="sm" variant="ghost" onClick={() => setPoll(emptyPoll())}>
            <BarChart3 /> 投票
          </Button>
        )}
        <span className="mr-auto" />
        {space.canModerate && (
          <>
            <Button size="sm" variant="ghost" disabled={!hasContent || create.isPending} onClick={() => submit({ draft: true })}>
              存草稿
            </Button>
            {scheduling ? (
              <Button size="sm" variant="outline" disabled={!hasContent || !publishAt || publishAtPast || needsTopic || create.isPending} onClick={() => submit({ publishAt: fromLocalInput(publishAt) })}>
                <CalendarClock /> 定时发布
              </Button>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setScheduling(true)}>
                <CalendarClock /> 定时发布
              </Button>
            )}
          </>
        )}
        <Button size="sm" disabled={!hasContent || needsTopic || pollIncomplete || create.isPending} onClick={() => submit()}>
          发布
        </Button>
      </div>
    </div>
  );
}

/**
 * "写点什么…" outside a space (the feed, the phone's "+"): pick one of the post spaces you may post in, then the
 * same composer. Members get no "Agent 起草" (design v0.4); writing help lives in 问知了.
 */
export function NewPostDialog({ open, onOpenChange, spaceId: initial }: { open: boolean; onOpenChange: (open: boolean) => void; spaceId?: string }) {
  const spaces = useQuery({ ...orpc.spaces.list.queryOptions(), enabled: open });
  const postable = spaces.data?.spaces.filter((s) => s.isMember && (s.type === "posts" || s.type === "images")) ?? [];
  const [spaceId, setSpaceId] = useState<string | undefined>(initial);
  const chosen = spaceId ?? postable[0]?.id;
  const space = useQuery({ ...orpc.spaces.get.queryOptions({ input: { spaceId: chosen! } }), enabled: open && !!chosen });
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="发帖" className="w-[40rem]">
      <label className="flex items-center gap-2 text-sm">
        <span className="text-muted-foreground">发布到</span>
        <select className="min-w-0 flex-1 rounded-lg border border-input bg-background px-3 py-2 text-sm" value={chosen ?? ""} onChange={(e) => setSpaceId(e.target.value)}>
          {postable.map((s) => (
            <option key={s.id} value={s.id}>
              {s.emoji ? `${s.emoji} ` : ""}
              {s.name}
            </option>
          ))}
        </select>
      </label>
      {spaces.isSuccess && postable.length === 0 && <p className="text-sm text-muted-foreground">你还没有加入可以发帖的空间。先去「浏览空间」加入一个吧。</p>}
      {space.data &&
        (space.data.canPost ? (
          <Composer key={space.data.id} space={space.data} onPosted={() => onOpenChange(false)} className="border-0 p-0" />
        ) : (
          <p className="rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground">
            {space.data.levelLock ? `这个空间${levelUnlockText(space.data.levelLock.requiredLevel)}发帖，你现在是第 ${space.data.levelLock.level} 级。` : "这个空间只有管理员和版主可以发帖，换一个空间吧。"}
          </p>
        ))}
    </Dialog>
  );
}
