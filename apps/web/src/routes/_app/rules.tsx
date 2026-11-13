import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { RichTextEditor } from "@/components/editor";
import { RichText } from "@/components/rich-text";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { isEmptyDoc, textToDoc, type Doc } from "@/lib/richtext";

export const Route = createFileRoute("/_app/rules")({ component: Rules });

/** A starting point for admins, after Skool's default rules. */
const TEMPLATE = `1. 友善待人：对事不对人，欢迎不同意见。
2. 不发广告和垃圾信息：推广需要先征得管理员同意。
3. 发在合适的空间：先看看空间说明，再发帖。
4. 保护隐私：不公开他人的私信和个人信息。
5. 有问题找管理员：看到违规内容，请用"举报"告诉我们。`;

/** The community rules: everyone reads them, admins edit them. Reports for "违反社区规则" and moderators point here. */
function Rules() {
  const queryClient = useQueryClient();
  const me = useQuery(orpc.me.get.queryOptions());
  const rules = useQuery(orpc.community.rules.queryOptions());
  const [editing, setEditing] = useState<Doc | null>(null);
  const save = useMutation(
    orpc.community.updateRules.mutationOptions({
      onSuccess: (data) => {
        queryClient.setQueryData(orpc.community.rules.queryKey(), data);
        setEditing(null);
      },
    }),
  );
  const isAdmin = me.data?.role === "admin";
  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="font-heading text-title">社区规则</h1>
          {rules.data?.updatedAt && <p className="mt-1 text-meta text-muted-foreground">更新于 {rules.data.updatedAt.toLocaleDateString("zh-CN")}</p>}
        </div>
        {isAdmin && editing === null && (
          <Button variant="outline" onClick={() => setEditing(rules.data?.rules ?? textToDoc(TEMPLATE))}>
            编辑
          </Button>
        )}
      </div>
      {editing !== null ? (
        <div className="space-y-3">
          <RichTextEditor value={editing} onChange={setEditing} label="社区规则" uploads={{ image: { purpose: "page_image" } }} contentClassName="min-h-72" />
          {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setEditing(null)}>
              取消
            </Button>
            <Button disabled={save.isPending} onClick={() => save.mutate({ rules: isEmptyDoc(editing) ? null : editing })}>
              保存
            </Button>
          </div>
        </div>
      ) : !isEmptyDoc(rules.data?.rules) ? (
        <article className="rounded-2xl border px-7 py-6">
          <RichText doc={rules.data?.rules} />
        </article>
      ) : (
        <div className="rounded-2xl border p-8 text-center text-sm text-muted-foreground">
          {isAdmin ? "还没有写社区规则。点「编辑」从模板开始。" : "管理员还没有写社区规则。"}
        </div>
      )}
    </div>
  );
}
