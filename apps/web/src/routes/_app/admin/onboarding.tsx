import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { Client } from "@terminus/client";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Field } from "@/components/ui/field";
import { RichTextEditor } from "@/components/editor";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { isEmptyDoc, textToDoc, type Doc } from "@/lib/richtext";
import { inputClass } from "@/components/ui/input";
import { QueryState } from "@/components/ui/states";

export const Route = createFileRoute("/_app/admin/onboarding")({ component: OnboardingAdmin });

type Settings = Awaited<ReturnType<Client["onboarding"]["settings"]>>;
type Step = Settings["checklist"][number];

const sectionClass = "space-y-4 rounded-xl border p-4 sm:p-6";
/** Template variables the server fills in (code identifiers, not copy). */
const NAME_VAR = "{name}";
const COMMUNITY_VAR = "{community}";

const KIND_LABELS: Record<Step["kind"], MessageDescriptor> = {
  profile: msg`Complete profile (automatic)`,
  introduce: msg`Post an introduction (automatic)`,
  join_space: msg`Join a space (automatic)`,
  comment: msg`Comment on someone's post (automatic)`,
  custom: msg`Custom (members check it off)`,
};

/** Admins: the welcome DM, the Get Started checklist, the About page and the sidebar links. */
function OnboardingAdmin() {
  const settings = useQuery(orpc.onboarding.settings.queryOptions());
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-sans font-semibold text-title">
          <Trans>Onboarding</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>
            A new member's first minute. Edit the rules on the{" "}
            <Link to="/rules" className="text-accent-foreground hover:underline">
              community rules
            </Link>{" "}
            page; the public introduction is on the{" "}
            <a href="/about" target="_blank" className="text-accent-foreground hover:underline">
              About page
            </a>
            .
          </Trans>
        </p>
      </div>
      {!settings.data && <QueryState query={settings} />}
      {settings.data && (
        <>
          <WelcomeDm settings={settings.data} />
          <Checklist settings={settings.data} />
          <AboutSettings settings={settings.data} />
        </>
      )}
      <SidebarLinks />
    </div>
  );
}

function useSave() {
  const queryClient = useQueryClient();
  const [saved, setSaved] = useState(false);
  const save = useMutation(
    orpc.onboarding.updateSettings.mutationOptions({
      onSuccess: (data) => {
        queryClient.setQueryData(orpc.onboarding.settings.queryKey(), data);
        queryClient.invalidateQueries({ queryKey: orpc.onboarding.get.key() });
        setSaved(true);
      },
    }),
  );
  return { save, saved, reset: () => setSaved(false) };
}

function WelcomeDm({ settings }: { settings: Settings }) {
  const { t } = useLingui();
  const [dm, setDm] = useState(settings.welcomeDm);
  const { save, saved, reset } = useSave();
  useEffect(() => setDm(settings.welcomeDm), [settings.welcomeDm]);
  const update = (patch: Partial<typeof dm>) => {
    reset();
    setDm((d) => ({ ...d, ...patch }));
  };
  // The message's variables, as placeholders of the label.
  const name = NAME_VAR;
  const community = COMMUNITY_VAR;
  const preview = dm.template.replace(/\{(名字|name)\}/g, t({ message: "Alex", comment: "Sample member name in the welcome message preview" })).replace(/\{(社区名|community)\}/g, t`this community`);
  return (
    <section className={sectionClass}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="text-h2 font-semibold">
            <Trans>Welcome message</Trans>
          </h2>
          <p className="text-sm text-muted-foreground">
            <Trans>Sent automatically 1–5 minutes after a new member joins. No push or email; it stays pinned in their inbox until read. Not sent to people who have already chatted.</Trans>
          </p>
        </div>
        <label className="flex shrink-0 items-center gap-2 text-sm">
          <input type="checkbox" checked={dm.enabled} onChange={(e) => update({ enabled: e.target.checked })} /> <Trans>On</Trans>
        </label>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">
            <Trans>Sender</Trans>
          </span>
          <select className={inputClass} value={dm.senderId ?? ""} onChange={(e) => update({ senderId: e.target.value || null })}>
            <option value="">{t`Built-in guide Agent (default)`}</option>
            {settings.senders.map((a) => (
              <option key={a.id} value={a.id}>
                {a.kind === "agent" ? `${a.displayName} (Agent)` : a.displayName}
              </option>
            ))}
          </select>
          <span className="block text-meta text-muted-foreground">
            {settings.effectiveSender ? <SentBy name={settings.effectiveSender.displayName} /> : t`No sender available, so nothing is sent for now`}
          </span>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">
            <Trans>Delay</Trans>
          </span>
          <select className={inputClass} value={dm.delayMinutes} onChange={(e) => update({ delayMinutes: Number(e.target.value) })}>
            {[1, 2, 3, 4, 5].map((m) => (
              <option key={m} value={m}>
                {t`${m} min after joining`}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Field label={t`Message (you can use ${name} and ${community})`}>
        <textarea className={inputClass} rows={4} maxLength={2000} value={dm.template} onChange={(e) => update({ template: e.target.value })} />
      </Field>
      <p className="rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-wrap">
        <span className="mr-2 text-meta text-muted-foreground">
          <Trans>Preview</Trans>
        </span>
        {preview}
      </p>
      <SaveRow error={save.error?.message} saved={saved} busy={save.isPending} onSave={() => save.mutate({ welcomeDm: dm })} />
    </section>
  );
}

function SaveRow({ error, saved, busy, onSave }: { error?: string; saved: boolean; busy: boolean; onSave: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-3">
      {error && <span className="text-sm text-destructive">{error}</span>}
      {saved && !error && (
        <span className="text-sm text-success">
          <Trans>Saved</Trans>
        </span>
      )}
      <Button disabled={busy} onClick={onSave}>
        <Trans>Save</Trans>
      </Button>
    </div>
  );
}

function Checklist({ settings }: { settings: Settings }) {
  const { t } = useLingui();
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  const [enabled, setEnabled] = useState(settings.checklistEnabled);
  const [steps, setSteps] = useState<Step[]>(settings.checklist);
  const { save, saved, reset } = useSave();
  useEffect(() => {
    setEnabled(settings.checklistEnabled);
    setSteps(settings.checklist);
  }, [settings.checklistEnabled, settings.checklist]);
  const edit = (i: number, patch: Partial<Step>) => {
    reset();
    setSteps((s) => s.map((step, j) => (j === i ? { ...step, ...patch } : step)));
  };
  const move = (i: number, d: -1 | 1) => {
    reset();
    setSteps((s) => {
      const next = [...s];
      [next[i], next[i + d]] = [next[i + d]!, next[i]!];
      return next;
    });
  };
  const postSpaces = spaces.data?.spaces.filter((s) => s.type === "posts") ?? [];
  return (
    <section className={sectionClass}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="text-h2 font-semibold">
            <Trans>Get Started checklist</Trans>
          </h2>
          <p className="text-sm text-muted-foreground">
            <Trans>The "Continue (1/3)" card at the top of the feed. Automatic steps are checked from the member's profile and activity; it disappears when everything is done or the member closes it.</Trans>
          </p>
        </div>
        <label className="flex shrink-0 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => {
              reset();
              setEnabled(e.target.checked);
            }}
          />{" "}
          <Trans>On</Trans>
        </label>
      </div>
      <ol className="space-y-3">
        {steps.map((step, i) => (
          <li key={step.id} className="space-y-2 rounded-xl border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label={t`Step type`} className="h-9 max-w-full rounded-lg border border-input bg-transparent px-2 text-sm" value={step.kind} onChange={(e) => edit(i, { kind: e.target.value as Step["kind"] })}>
                {(Object.keys(KIND_LABELS) as Step["kind"][]).map((k) => (
                  <option key={k} value={k}>
                    {t(KIND_LABELS[k])}
                  </option>
                ))}
              </select>
              <input aria-label={t`Title`} className={`${inputClass} min-w-40 flex-1`} placeholder={t`Title`} maxLength={100} value={step.title} onChange={(e) => edit(i, { title: e.target.value })} />
              <Button variant="ghost" size="icon" aria-label={t`Move up`} disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp />
              </Button>
              <Button variant="ghost" size="icon" aria-label={t`Move down`} disabled={i === steps.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown />
              </Button>
              <Button variant="ghost" size="icon" aria-label={t`Delete`} onClick={() => setSteps((s) => s.filter((_, j) => j !== i))}>
                <Trash2 />
              </Button>
            </div>
            <input aria-label={t`Description (optional)`} className={inputClass} placeholder={t`Description (optional)`} maxLength={300} value={step.description ?? ""} onChange={(e) => edit(i, { description: e.target.value || null })} />
            {step.kind === "custom" && (
              <input aria-label={t`Link`} className={inputClass} placeholder={t`Link (optional, https://… or /rules)`} value={step.url ?? ""} onChange={(e) => edit(i, { url: e.target.value || null })} />
            )}
            {(step.kind === "introduce" || step.kind === "join_space") && (
              <select aria-label={t`Space`} className={inputClass} value={step.spaceId ?? ""} onChange={(e) => edit(i, { spaceId: e.target.value || null })}>
                <option value="">{step.kind === "introduce" ? t`First post in any space` : t`Any space they join`}</option>
                {postSpaces.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.emoji ?? "#"} {s.name}
                  </option>
                ))}
              </select>
            )}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={steps.length >= 8}
            onClick={() => setSteps((s) => [...s, { id: `new-${Date.now()}`, kind: "custom", title: "", description: null, url: null, spaceId: null }])}
          >
            <Plus /> <Trans>Add step</Trans>
          </Button>
          <Button variant="ghost" size="sm" disabled={save.isPending} onClick={() => save.mutate({ checklist: null })}>
            <Trans>Restore defaults</Trans>
          </Button>
        </div>
        <SaveRow
          error={save.error?.message}
          saved={saved}
          busy={save.isPending || steps.some((s) => !s.title.trim())}
          onSave={() =>
            save.mutate({
              checklistEnabled: enabled,
              checklist: steps.map((s) => ({ ...s, id: s.id.startsWith("new-") ? undefined : s.id })),
            })
          }
        />
      </div>
    </section>
  );
}

function AboutSettings({ settings }: { settings: Settings }) {
  const { t } = useLingui();
  // Older About texts are plain text; they open in the editor as paragraphs.
  const [about, setAbout] = useState<Doc>(() => settings.about ?? textToDoc(settings.description ?? ""));
  const [video, setVideo] = useState(settings.introVideoUrl ?? "");
  const { save, saved, reset } = useSave();
  return (
    <section className={sectionClass}>
      <div>
        <h2 className="text-h2 font-semibold">
          <Trans>About page</Trans>
        </h2>
        <p className="text-sm text-muted-foreground">
          <Trans>Visible to visitors who aren't signed in: the community introduction, intro video, member count, admins and the join button.</Trans>
        </p>
      </div>
      <div className="space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Community introduction</Trans>
        </span>
        <RichTextEditor
          value={about}
          label={t`Community introduction`}
          placeholder={t`Introduce this community: what people do here and who it's for`}
          onChange={(doc) => {
            reset();
            setAbout(doc);
          }}
          uploads={{ image: { purpose: "page_image" } }}
          contentClassName="min-h-28"
        />
      </div>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Intro video link (YouTube, Vimeo, Bilibili or a video file)</Trans>
        </span>
        <input
          className={inputClass}
          placeholder="https://…"
          value={video}
          onChange={(e) => {
            reset();
            setVideo(e.target.value);
          }}
        />
      </label>
      <SaveRow
        error={save.error?.message}
        saved={saved}
        busy={save.isPending}
        onSave={() => save.mutate({ about: isEmptyDoc(about) ? null : about, introVideoUrl: video.trim() || null })}
      />
    </section>
  );
}

function SidebarLinks() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const links = useQuery(orpc.community.links.queryOptions());
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [emoji, setEmoji] = useState("");
  const onSuccess = (data: Awaited<ReturnType<Client["community"]["links"]>>) => queryClient.setQueryData(orpc.community.links.queryKey(), data);
  const create = useMutation(
    orpc.community.createLink.mutationOptions({
      onSuccess: (data) => {
        onSuccess(data);
        setLabel("");
        setUrl("");
        setEmoji("");
      },
    }),
  );
  const update = useMutation(orpc.community.updateLink.mutationOptions({ onSuccess }));
  const remove = useMutation(orpc.community.deleteLink.mutationOptions({ onSuccess }));
  const items = links.data?.items ?? [];
  const swap = async (a: (typeof items)[number], b: (typeof items)[number]) => {
    await update.mutateAsync({ linkId: a.id, position: b.position });
    await update.mutateAsync({ linkId: b.id, position: a.position });
  };
  const error = create.error ?? update.error ?? remove.error;
  return (
    <section className={sectionClass}>
      <div>
        <h2 className="text-h2 font-semibold">
          <Trans>Sidebar links</Trans>
        </h2>
        <p className="text-sm text-muted-foreground">
          <Trans>Resources, intro videos or external sites, shown under "Community rules" in the sidebar.</Trans>
        </p>
      </div>
      {items.length > 0 && (
        <ul className="divide-y rounded-xl border">
          {items.map((link, i) => (
            <li key={link.id} className="flex items-center gap-2 px-3 py-2 text-sm">
              <span className="w-6 shrink-0 text-center">{link.emoji ?? "🔗"}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium break-words">{link.label}</span>
                <span className="block truncate text-meta text-muted-foreground">{link.url}</span>
              </span>
              <Button variant="ghost" size="icon" aria-label={t`Move up`} disabled={i === 0 || update.isPending} onClick={() => swap(link, items[i - 1]!)}>
                <ArrowUp />
              </Button>
              <Button variant="ghost" size="icon" aria-label={t`Delete`} disabled={remove.isPending} onClick={() => remove.mutate({ linkId: link.id })}>
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <input className={`${inputClass} w-16`} placeholder="🎬" maxLength={16} value={emoji} onChange={(e) => setEmoji(e.target.value)} aria-label={t`Icon`} />
        <input aria-label={t`Name`} className={`${inputClass} w-40 min-w-0 flex-1 sm:flex-none`} placeholder={t`Name`} maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
        <input aria-label={t`Link address`} className={`${inputClass} min-w-48 flex-1`} placeholder={t`https://… or /rules`} value={url} onChange={(e) => setUrl(e.target.value)} />
        <Button disabled={!label.trim() || !url.trim() || create.isPending} onClick={() => create.mutate({ label, url, emoji: emoji || null })}>
          <Plus /> <Trans>Add</Trans>
        </Button>
      </div>
      {error && <p className="text-sm text-destructive">{error.message}</p>}
    </section>
  );
}

function SentBy({ name }: { name: string }) {
  return <Trans>Currently sent by {name}</Trans>;
}
