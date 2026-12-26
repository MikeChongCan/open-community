import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatDate } from "@terminus/client";
import { RichTextEditor } from "@/components/editor";
import { RichText } from "@/components/rich-text";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { isEmptyDoc, textToDoc, type Doc } from "@/lib/richtext";
import { QueryState, EmptyState, Skeleton } from "@/components/ui/states";
import { ScrollText } from "lucide-react";

export const Route = createFileRoute("/_app/rules")({ component: Rules });

/** A starting point for admins, after Skool's default rules (built at call time so it follows the active locale). */
const template = () => t`1. Be kind: focus on ideas, not people, and welcome different opinions.
2. No ads or spam: get an admin's approval before promoting anything.
3. Post in the right space: read the space description before you post.
4. Protect privacy: don't share other people's direct messages or personal information.
5. Questions? Ask an admin: if you see content that breaks the rules, tell us with "Report".`;

/** The community rules: everyone reads them, admins edit them. Reports for "Breaks community rules" and moderators point here. */
function Rules() {
  const { t } = useLingui();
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
        <div className="min-w-0">
          <h1 className="font-sans font-semibold text-title"><Trans>Community rules</Trans></h1>
          {rules.data?.updatedAt && <p className="mt-1 text-meta text-muted-foreground"><UpdatedAt date={rules.data.updatedAt} /></p>}
        </div>
        {isAdmin && editing === null && (
          <Button variant="outline" className="shrink-0" onClick={() => setEditing(rules.data?.rules ?? textToDoc(template()))}>
            <Trans>Edit</Trans>
          </Button>
        )}
      </div>
      {!rules.data ? (
        <QueryState query={rules} skeleton={<Skeleton className="h-64 rounded-xl" />} />
      ) : editing !== null ? (
        <div className="space-y-3">
          <RichTextEditor value={editing} onChange={setEditing} label={t`Community rules`} uploads={{ image: { purpose: "page_image" } }} contentClassName="min-h-72" />
          {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={() => setEditing(null)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button disabled={save.isPending} onClick={() => save.mutate({ rules: isEmptyDoc(editing) ? null : editing })}>
              <Trans>Save</Trans>
            </Button>
          </div>
        </div>
      ) : !isEmptyDoc(rules.data?.rules) ? (
        <article className="rounded-xl border px-7 py-6">
          <RichText doc={rules.data?.rules} />
        </article>
      ) : (
        <EmptyState
          icon={ScrollText}
          {...(isAdmin
            ? {
                title: t`No community rules yet`,
                description: t`Start from a template, then make it yours.`,
                action: (
                  <Button size="sm" onClick={() => setEditing(textToDoc(template()))}>
                    <Trans>Start from a template</Trans>
                  </Button>
                ),
              }
            : { title: t`The admins haven't written community rules yet`, noAction: "Only admins write the rules" })}
        />
      )}
    </div>
  );
}

function UpdatedAt({ date }: { date: Date }) {
  const when = formatDate(date);
  return <Trans>Updated {when}</Trans>;
}
