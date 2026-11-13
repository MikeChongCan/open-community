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

const MAX_TOPICS = 10;

type Settings = SpaceDetail["postSettings"];
const TOGGLES: { key: keyof Settings; label: string; hint?: string }[] = [
  { key: "membersCanPost", label: "允许成员发帖", hint: "关闭后是公告空间：只有管理员和版主发帖，成员仍可评论" },
  { key: "allowTitles", label: "帖子可以有标题" },
  { key: "allowCover", label: "帖子可以有封面图" },
  { key: "excludeFromFeed", label: "不进首页动态和摘要", hint: "帖子只在这个空间里出现" },
  { key: "membersCanChooseSort", label: "允许成员自选排序", hint: "关闭后成员看到的是默认排序（或话题的默认排序）" },
  { key: "topicRequired", label: "发帖必须选话题" },
];

/**
 * Space settings for posts: community admins change how the space works; admins and moderators of the
 * space manage its topics. Name, visibility and members stay on the admin spaces page.
 */
export function SpaceSettingsDialog({ space, isAdmin, open, onOpenChange }: { space: SpaceDetail; isAdmin: boolean; open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const update = useMutation(orpc.spaces.update.mutationOptions({ onSuccess: () => queryClient.invalidateQueries(), onError: (e) => setError(e.message) }));
  const s = space.postSettings;
  const save = (patch: Partial<Settings>) => update.mutate({ spaceId: space.id, postSettings: patch });

  if (space.type === "chat") {
    return (
      <Dialog open={open} onOpenChange={onOpenChange} title="空间设置" className="w-[36rem]">
        {isAdmin && (
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">聊天</h3>
              <Link to="/admin/spaces" search={{ spaceId: space.id }} className="text-sm text-accent-foreground hover:underline">
                名称、可见性和成员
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
                新成员可以看到历史消息
                <span className="block text-xs text-muted-foreground">关闭后，新成员只看到加入之后的消息；管理员和版主始终看到全部。</span>
              </span>
            </label>
            <label className="block space-y-1 text-sm">
              <span className="text-muted-foreground">谁可以发消息（管理员和版主不受限制）</span>
              <LevelSelect className={inputClass} value={space.writeMinLevel} disabled={update.isPending} onChange={(level) => update.mutate({ spaceId: space.id, writeMinLevel: level })} />
            </label>
            {error && <p className="text-sm text-destructive">{error}</p>}
          </section>
        )}
        <p className="text-xs text-muted-foreground">置顶消息和 @everyone / @all / @space 只有管理员和版主可以使用，且只能用在主消息里，不能用在线程中。</p>
        <div className="flex justify-end">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            完成
          </Button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="空间设置" className="w-[36rem]">
      {isAdmin && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">发帖</h3>
            <Link to="/admin/spaces" search={{ spaceId: space.id }} className="text-sm text-accent-foreground hover:underline">
              名称、可见性和成员
            </Link>
          </div>
          {TOGGLES.map((t) => (
            <label key={t.key} className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={s[t.key] as boolean} disabled={update.isPending} onChange={(e) => save({ [t.key]: e.target.checked })} />
              <span>
                {t.label}
                {t.hint && <span className="block text-xs text-muted-foreground">{t.hint}</span>}
              </span>
            </label>
          ))}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="text-muted-foreground">帖子默认排序</span>
              <select className={inputClass} value={s.defaultSort} onChange={(e) => save({ defaultSort: e.target.value as PostSort })}>
                {Object.entries(POST_SORTS).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-sm">
              <span className="text-muted-foreground">评论默认排序</span>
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
              <span className="text-muted-foreground">谁参加这个空间的活动</span>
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
                    <span className="block text-xs text-muted-foreground">{RSVP_MODE_LABELS[mode].hint}</span>
                  </span>
                </label>
              ))}
              <p className="text-xs text-muted-foreground">邀请只在活动发布时发出；离开空间的成员，邀请和报名会自动撤回。</p>
            </div>
          )}
          <label className="block space-y-1 text-sm">
            <span className="text-muted-foreground">谁可以发帖（按等级解锁；管理员和版主不受限制）</span>
            <LevelSelect className={inputClass} value={space.writeMinLevel} disabled={update.isPending} onChange={(level) => update.mutate({ spaceId: space.id, writeMinLevel: level })} />
          </label>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </section>
      )}
      <TopicsSection spaceId={space.id} />
      <div className="flex justify-end">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          完成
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
  return (
    <section className="space-y-3 border-t pt-4">
      <div>
        <h3 className="text-sm font-semibold">话题</h3>
        <p className="text-xs text-muted-foreground">每个空间最多 {MAX_TOPICS} 个，每篇帖子最多 5 个。删除话题前要把它的帖子移到另一个话题。</p>
      </div>
      <div className="divide-y rounded-xl border">
        {items.map((t) => (
          <TopicRow key={t.id} topic={t} others={items.filter((x) => x.id !== t.id)} onError={setError} />
        ))}
        {items.length === 0 && <p className="p-3 text-sm text-muted-foreground">还没有话题。</p>}
      </div>
      {items.length < MAX_TOPICS && (
        <div className="flex gap-2">
          <input className={inputClass} placeholder="新话题名称" value={name} maxLength={50} onChange={(e) => setName(e.target.value)} />
          <Button disabled={!name.trim() || create.isPending} onClick={() => create.mutate({ spaceId, name })}>
            添加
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
  return (
    <div className="space-y-2 p-3 text-sm">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium">
          {topic.name} <span className="text-xs font-normal text-muted-foreground">{topic.postCount} 篇</span>
        </span>
        <label className="flex items-center gap-1 text-xs text-muted-foreground">
          <input type="checkbox" checked={topic.adminOnly} onChange={(e) => update.mutate({ topicId: topic.id, adminOnly: e.target.checked })} />
          仅管理员
        </label>
        <select
          className="rounded-md border border-input bg-transparent px-1.5 py-1 text-xs"
          aria-label="话题默认排序"
          value={topic.defaultSort ?? ""}
          onChange={(e) => update.mutate({ topicId: topic.id, defaultSort: (e.target.value || null) as PostSort | null })}
        >
          <option value="">跟随空间排序</option>
          {Object.entries(POST_SORTS).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        <Button
          size="icon"
          variant="ghost"
          aria-label="删除话题"
          onClick={() => (topic.postCount > 0 ? setMoving((v) => !v) : confirm(`删除话题「${topic.name}」？`) && remove.mutate({ topicId: topic.id }))}
        >
          <Trash2 />
        </Button>
      </div>
      {moving && (
        <div className="flex items-center gap-2">
          <select className={inputClass} value={moveTo} onChange={(e) => setMoveTo(e.target.value)} aria-label="移到话题">
            <option value="">把 {topic.postCount} 篇帖子移到…</option>
            {others.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
          <Button size="sm" variant="destructive" disabled={!moveTo || remove.isPending} onClick={() => remove.mutate({ topicId: topic.id, moveToTopicId: moveTo })}>
            移动并删除
          </Button>
        </div>
      )}
    </div>
  );
}
