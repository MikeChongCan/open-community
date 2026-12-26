import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useBlocker } from "@tanstack/react-router";
import { EyeOff, ExternalLink, Monitor, Rocket, Save, Smartphone } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Trans, useLingui } from "@lingui/react/macro";
import { errorMessage, formatFull, formatNumber, LANDING_HTML_MAX_CHARS } from "@terminus/client";
import { isLocale, LOCALE_NAMES, LOCALES, type Locale } from "@terminus/i18n";
import {
  AssetPanel,
  HelpBox,
  SaveWarnings,
  StatusBadge,
  VersionHistory,
  type LandingStatus,
  type LandingVersion,
  type LandingVersionSummary,
} from "@/components/admin-landing/panels";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/ui/input";
import { ErrorState, Skeleton, QueryState } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { client, orpc } from "@/lib/api";
import { cn, scrollBehavior } from "@/lib/utils";
import { askToConfirm, ConfirmDialog } from "@/components/ui/confirm-dialog";

export const Route = createFileRoute("/_app/admin/landing")({ component: LandingAdminPage });

/** Admin: the landing page signed-out visitors get at "/", one HTML document per language, with drafts, preview, images and version history. */
function LandingAdminPage() {
  const { t, i18n } = useLingui();
  const [locale, setLocale] = useState<Locale>(isLocale(i18n.locale) ? i18n.locale : LOCALES[0]);
  const [dirty, setDirty] = useState(false);
  const statuses = useQuery(orpc.landing.list.queryOptions());
  const leave = (action: string) => askToConfirm({ title: t`Leave without saving?`, description: t`You have unsaved changes to this landing page.`, action });
  useBlocker({ shouldBlockFn: async () => dirty && !(await leave(t`Leave page`)), enableBeforeUnload: () => dirty });

  const switchTo = async (next: Locale) => {
    if (next === locale || (dirty && !(await leave(t`Discard changes`)))) return;
    setDirty(false);
    setLocale(next);
  };
  const status = statuses.data?.items.find((s) => s.locale === locale);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-title">
          <Trans>Landing page</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>
            The page visitors who are not signed in see at your site's address, one per language. Visitors get the page in their language, else in the community's default language; with none
            published they get the app's own home page. Members always get the app.
          </Trans>
        </p>
      </div>

      {statuses.error ? (
        <ErrorState error={statuses.error} onRetry={() => statuses.refetch()} />
      ) : (
        <div role="tablist" aria-label={t`Languages`} className="flex flex-wrap gap-1 border-b">
          {LOCALES.map((l) => {
            const s = statuses.data?.items.find((x) => x.locale === l);
            return (
              <button
                key={l}
                type="button"
                role="tab"
                aria-selected={l === locale}
                className={cn("-mb-px flex items-center gap-2 border-b-2 px-3 py-2 text-sm", l === locale ? "border-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground")}
                onClick={() => switchTo(l)}
              >
                <span lang={l}>{LOCALE_NAMES[l]}</span>
                {s ? <StatusBadge status={s.status} /> : <Skeleton className="h-5 w-14 rounded-full" />}
              </button>
            );
          })}
        </div>
      )}

      {status ? <LocaleEditor key={locale} locale={locale} status={status} onDirtyChange={setDirty} /> : !statuses.error && <QueryState query={statuses} skeleton={<Skeleton className="h-[60dvh] rounded-xl" />} />}
    </div>
  );
}

type Form = { html: string; title: string; description: string; ogImageUrl: string };
const EMPTY_FORM: Form = { html: "", title: "", description: "", ogImageUrl: "" };
const sameForm = (a: Form, b: Form) => a.html === b.html && a.title === b.title && a.description === b.description && a.ogImageUrl === b.ogImageUrl;

/** The title, description and OG image the HTML document itself declares (what the server uses when no override is sent). */
function documentMeta(html: string) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const clean = (v: string | null | undefined) => v?.replace(/\s+/g, " ").trim() ?? "";
  return {
    title: clean(doc.querySelector("title")?.textContent),
    description: clean(doc.querySelector('meta[name="description" i]')?.getAttribute("content")),
    ogImageUrl: clean(doc.querySelector('meta[property="og:image" i]')?.getAttribute("content")),
  };
}

/**
 * A saved version as an editor form. The title, description and OG image fields are overrides: a version's stored value
 * that only repeats what its document declares is left empty, so editing the document's own tags keeps working.
 */
function formOf(version: LandingVersion | null): Form {
  if (!version) return EMPTY_FORM;
  const own = documentMeta(version.source);
  const override = (stored: string | null, declared: string) => (stored && stored !== declared ? stored : "");
  return {
    html: version.source,
    title: override(version.title, own.title),
    description: override(version.description, own.description),
    ogImageUrl: override(version.ogImageUrl, own.ogImageUrl),
  };
}

type Confirm = { kind: "publish" } | { kind: "unpublish" } | { kind: "restore"; version: LandingVersionSummary };

/** One language: the HTML editor and its fields, save/publish/unpublish, the preview, version history, images and help. */
function LocaleEditor({ locale, status, onDirtyChange }: { locale: Locale; status: LandingStatus; onDirtyChange: (dirty: boolean) => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const page = useQuery(orpc.landing.get.queryOptions({ input: { locale } }));
  const textarea = useRef<HTMLTextAreaElement>(null);
  /** The version the editor was loaded from (null: nothing saved yet) and its form, to tell whether there are unsaved changes. */
  const [loaded, setLoaded] = useState<{ id: string | null; form: Form } | null>(null);
  const [form, setForm] = useState<Form>(EMPTY_FORM);
  const [note, setNote] = useState("");
  const [justSavedId, setJustSavedId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  /** A version from the history loaded as unsaved changes on top of `loaded` (null: the content came from `loaded`). */
  const [editFromId, setEditFromId] = useState<string | null>(null);

  const dirty = loaded !== null && !sameForm(form, loaded.form);
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const load = (version: LandingVersion | null) => {
    const next = formOf(version);
    setLoaded({ id: version?.id ?? null, form: next });
    setForm(next);
    setNote("");
    setEditFromId(null);
  };
  const base = page.data ? (page.data.draft ?? page.data.published) : undefined;
  /** undefined: not loaded yet; null: loaded, nothing saved in this language; else the version the server has. */
  const baseId = base === undefined ? undefined : (base?.id ?? null);
  // First load, and later drafts saved elsewhere (another admin, an agent over MCP) while there is nothing unsaved here.
  useEffect(() => {
    if (base === undefined) return;
    if (loaded === null || ((base?.id ?? null) !== loaded.id && !dirty)) load(base);
  }, [baseId]); // Reacts to the server's version changing, not to typing.
  const newerElsewhere = base !== undefined && loaded !== null && (base?.id ?? null) !== loaded.id;

  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.landing.key() });
  const save = useMutation({
    mutationFn: () =>
      client.landing.saveDraft({
        locale,
        html: form.html,
        title: form.title.trim() || undefined,
        description: form.description.trim() || undefined,
        ogImageUrl: form.ogImageUrl.trim() || undefined,
        note: note.trim() || undefined,
      }),
    onSuccess: (r) => {
      queryClient.setQueryData(orpc.landing.get.queryKey({ input: { locale } }), (old) => (old ? { ...old, draft: r.version } : old));
      load(r.version);
      setJustSavedId(r.versionId);
      setPreviewId(null);
      void refresh();
    },
    onError: (e) => toast({ message: errorMessage(e), tone: "error" }),
  });
  const publish = useMutation({
    mutationFn: (versionId?: string) => client.landing.publish({ locale, versionId }),
    onSuccess: async (_, versionId) => {
      setConfirm(null);
      toast({ message: versionId ? t`That version is live and is now the draft` : t`Landing page published` });
      await refresh();
      // A rollback makes that version the draft: the editor follows (the confirmation said unsaved changes are replaced).
      if (versionId) load(queryClient.getQueryData(orpc.landing.get.queryKey({ input: { locale } }))?.draft ?? null);
    },
    onError: (e) => toast({ message: errorMessage(e), tone: "error" }),
  });
  const unpublish = useMutation({
    mutationFn: () => client.landing.unpublish({ locale }),
    onSuccess: () => {
      setConfirm(null);
      toast({ message: t`Landing page taken offline` });
      void refresh();
    },
    onError: (e) => toast({ message: errorMessage(e), tone: "error" }),
  });

  // Any saved version, as unsaved changes: the draft stays what it was until this is saved.
  const loadVersion = useMutation({
    mutationFn: (versionId: string) => client.landing.version({ locale, versionId }),
    onSuccess: (version) => {
      setForm(formOf(version));
      setEditFromId(version.id);
      setNote("");
      textarea.current?.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
    },
    onError: (e) => toast({ message: errorMessage(e), tone: "error" }),
  });

  const insert = (snippet: string) => {
    const el = textarea.current;
    const start = el?.selectionStart ?? form.html.length;
    const end = el?.selectionEnd ?? start;
    setForm((f) => ({ ...f, html: f.html.slice(0, start) + snippet + f.html.slice(end) }));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + snippet.length, start + snippet.length);
    });
  };

  if (!page.data) return <QueryState query={page} skeleton={<Skeleton className="h-[60dvh] rounded-xl" />} />;
  if (loaded === null) return <Skeleton className="h-[60dvh] rounded-xl" />;

  const draft = page.data.draft;
  const tooLong = form.html.length > LANDING_HTML_MAX_CHARS;
  const canSave = form.html.trim().length > 0 && !tooLong && (dirty || loaded.id === null);
  const canPublish = !dirty && (status.status === "draft" || status.status === "changed");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (canSave) save.mutate();
  };
  const publishedAt = status.publishedAt ? formatFull(new Date(status.publishedAt)) : null;
  const restoreDate = confirm?.kind === "restore" ? formatFull(new Date(confirm.version.createdAt)) : "";
  const mayReplace = async () => !dirty || askToConfirm({ title: t`Replace your unsaved changes in the editor?`, action: t`Replace changes` });
  const confirmLoad = async (version: LandingVersion | null) => {
    if (await mayReplace()) load(version);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge status={status.status} />
        <span className="text-muted-foreground">
          {publishedAt ? <Trans>Published {publishedAt}</Trans> : <Trans>Not published in this language</Trans>}
        </span>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          {status.publishedVersionId && (
            <Button variant="outline" size="sm" className="text-destructive" onClick={() => setConfirm({ kind: "unpublish" })}>
              <EyeOff /> <Trans>Unpublish</Trans>
            </Button>
          )}
          <Button size="sm" disabled={!canPublish || publish.isPending} title={dirty ? t`Save your changes before publishing` : undefined} onClick={() => setConfirm({ kind: "publish" })}>
            <Rocket /> <Trans>Publish draft</Trans>
          </Button>
        </div>
      </div>

      {newerElsewhere && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-warning/30 bg-warning/10 p-3 text-sm">
          <span className="flex-1">
            <Trans>A newer draft was saved somewhere else (by another admin or an agent) while you were editing.</Trans>
          </span>
          <Button variant="outline" size="sm" onClick={() => confirmLoad(base ?? null)}>
            <Trans>Load the newer draft</Trans>
          </Button>
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-2">
        <form onSubmit={submit} className="space-y-4 rounded-xl border p-5">
          <label className="block space-y-1.5 text-sm">
            <span className="flex items-baseline justify-between gap-2">
              <span className="font-medium">
                <Trans>HTML</Trans>
              </span>
              <span className={cn("text-meta tabular-nums", tooLong ? "text-destructive" : "text-muted-foreground")}>
                {formatNumber(form.html.length)} / {formatNumber(LANDING_HTML_MAX_CHARS)}
              </span>
            </span>
            <textarea
              ref={textarea}
              rows={24}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              wrap="off"
              className={cn(inputClass, "min-h-[50dvh] resize-y font-mono text-meta leading-relaxed")}
              placeholder={"<!doctype html>\n<html>\n  <head><title>…</title></head>\n  <body>\n    {{waitlist_form}}\n  </body>\n</html>"}
              value={form.html}
              aria-invalid={tooLong || undefined}
              onChange={(e) => setForm((f) => ({ ...f, html: e.target.value }))}
            />
            {tooLong && (
              <span className="block text-meta text-destructive">
                <Trans>The page is longer than the limit. Move large inline images to uploaded images, or trim the CSS.</Trans>
              </span>
            )}
          </label>
          <MetaFields form={form} onChange={setForm} />
          <label className="block space-y-1.5 text-sm">
            <span className="block font-medium">
              <Trans>Version note (optional)</Trans>
            </span>
            <input className={inputClass} value={note} maxLength={500} placeholder={t`What changed`} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={!canSave || save.isPending}>
              <Save /> {save.isPending ? <Trans>Saving…</Trans> : <Trans>Save draft</Trans>}
            </Button>
            {dirty && (
              <span className="text-meta text-muted-foreground">
                <Trans>Unsaved changes</Trans>
              </span>
            )}
          </div>
          {draft && <SaveWarnings warnings={draft.warnings} justSaved={justSavedId === draft.id} />}
        </form>

        <PreviewPanel locale={locale} hasVersion={loaded.id !== null || draft !== null} versionId={previewId} onShowDraft={() => setPreviewId(null)} />
      </div>

      <VersionHistory
        locale={locale}
        previewId={previewId}
        inEditorId={(dirty && editFromId) || loaded.id}
        dirty={dirty}
        loadingId={loadVersion.isPending ? (loadVersion.variables ?? null) : null}
        onPreview={setPreviewId}
        onPublish={(version) => setConfirm({ kind: "restore", version })}
        onLoad={async (id) => {
          if (await mayReplace()) loadVersion.mutate(id);
        }}
      />
      <AssetPanel onInsert={insert} />
      <HelpBox onInsert={insert} />

      <ConfirmDialog
        open={confirm?.kind === "publish"}
        onCancel={() => setConfirm(null)}
        title={t`Publish this landing page?`}
        description={t`Visitors who are not signed in get the current draft at once.`}
        action={t`Publish`}
        tone="default"
        pending={publish.isPending}
        onConfirm={() => publish.mutate(undefined)}
      />
      <ConfirmDialog
        open={confirm?.kind === "unpublish"}
        onCancel={() => setConfirm(null)}
        title={t`Take this landing page offline?`}
        description={t`Visitors who would get this language get the default language's page instead, or the app's own home page if there is none. The draft and history are kept.`}
        action={t`Unpublish`}
        pending={unpublish.isPending}
        onConfirm={() => unpublish.mutate()}
      />
      <ConfirmDialog
        open={confirm?.kind === "restore"}
        onCancel={() => setConfirm(null)}
        title={t`Publish this version?`}
        description={
          confirm?.kind !== "restore"
            ? undefined
            : dirty
              ? t`Visitors get the version saved ${restoreDate} at once, and it becomes the draft. Your unsaved changes in the editor are replaced by it.`
              : t`Visitors get the version saved ${restoreDate} at once, and it becomes the draft.`
        }
        action={t`Publish`}
        tone="default"
        pending={publish.isPending}
        onConfirm={() => confirm?.kind === "restore" && publish.mutate(confirm.version.id)}
      />
    </div>
  );
}

/** Title, description and OG image: overrides of the document's own tags, whose values show as the placeholders. */
function MetaFields({ form, onChange }: { form: Form; onChange: (update: (form: Form) => Form) => void }) {
  const { t } = useLingui();
  const html = useDeferredValue(form.html);
  const own = useMemo(() => documentMeta(html), [html]);
  const field = (key: "title" | "description" | "ogImageUrl", value: string) => onChange((f) => ({ ...f, [key]: value }));
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium">
        <Trans>Page details</Trans>
      </legend>
      <p className="text-meta text-muted-foreground">
        <Trans>Leave a field empty to use what the HTML document declares (shown greyed out).</Trans>
      </p>
      <label className="block space-y-1.5 text-sm">
        <span className="block">
          <Trans>Title</Trans>
        </span>
        <input className={inputClass} value={form.title} maxLength={200} placeholder={own.title || t`No title in the document`} onChange={(e) => field("title", e.target.value)} />
      </label>
      <label className="block space-y-1.5 text-sm">
        <span className="block">
          <Trans>Description</Trans>
        </span>
        <textarea
          rows={2}
          className={inputClass}
          value={form.description}
          maxLength={500}
          placeholder={own.description || t`No description in the document`}
          onChange={(e) => field("description", e.target.value)}
        />
      </label>
      <label className="block space-y-1.5 text-sm">
        <span className="block">
          <Trans>Social sharing image (OG image) URL</Trans>
        </span>
        <input
          className={inputClass}
          value={form.ogImageUrl}
          maxLength={2000}
          inputMode="url"
          placeholder={own.ogImageUrl || t`An https URL or an uploaded image's /files/… URL`}
          onChange={(e) => field("ogImageUrl", e.target.value)}
        />
      </label>
    </fieldset>
  );
}

/** The page as visitors get it (placeholders filled), in a sandbox without scripts, at desktop or phone width. */
function PreviewPanel({ locale, hasVersion, versionId, onShowDraft }: { locale: Locale; hasVersion: boolean; versionId: string | null; onShowDraft: () => void }) {
  const { t } = useLingui();
  const [width, setWidth] = useState<"desktop" | "mobile">("desktop");
  const preview = useQuery({ ...orpc.landing.preview.queryOptions({ input: { locale, versionId: versionId ?? undefined } }), enabled: hasVersion });
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-xl border p-5" aria-labelledby="landing-preview">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="landing-preview" className="text-h2 font-semibold">
          <Trans>Preview</Trans>
        </h2>
        <span className="text-meta text-muted-foreground">{versionId ? <Trans>An earlier version</Trans> : <Trans>The saved draft</Trans>}</span>
        {versionId && (
          <Button variant="link" size="sm" className="h-auto px-0" onClick={onShowDraft}>
            <Trans>Show the draft</Trans>
          </Button>
        )}
        <div className="ml-auto flex items-center gap-1" role="group" aria-label={t`Preview width`}>
          <Button variant={width === "desktop" ? "selected" : "ghost"} size="icon" aria-pressed={width === "desktop"} aria-label={t`Desktop width`} onClick={() => setWidth("desktop")}>
            <Monitor />
          </Button>
          <Button variant={width === "mobile" ? "selected" : "ghost"} size="icon" aria-pressed={width === "mobile"} aria-label={t`Phone width`} onClick={() => setWidth("mobile")}>
            <Smartphone />
          </Button>
          {preview.data && (
            <a href={`/?landing_preview=${encodeURIComponent(preview.data.versionId)}`} target="_blank" rel="noopener noreferrer" className="ml-1 inline-flex items-center gap-1 text-sm text-primary hover:underline">
              <ExternalLink className="size-4" aria-hidden /> <Trans>Open preview in new tab</Trans>
            </a>
          )}
        </div>
      </div>
      <p className="text-meta text-muted-foreground">
        <Trans>Only saved versions can be previewed: save the draft to see your changes.</Trans>
      </p>
      <div className="flex min-h-[60dvh] flex-1 justify-center overflow-auto rounded-xl border bg-muted/40">
        {!hasVersion ? (
          <p className="self-center p-6 text-center text-sm text-muted-foreground">
            <Trans>Nothing saved in this language yet. Write the page and save a draft to preview it.</Trans>
          </p>
        ) : !preview.data ? (
          <div className="w-full self-center">
            <QueryState compact query={preview} skeleton={<Skeleton className="h-[60dvh] w-full" />} />
          </div>
        ) : (
          <iframe
            title={t`Landing page preview`}
            sandbox=""
            srcDoc={preview.data.html}
            className={cn("h-[70dvh] bg-white", width === "mobile" ? "w-[390px] max-w-full border-x" : "w-full")}
          />
        )}
      </div>
    </section>
  );
}
