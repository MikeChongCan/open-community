import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Copy, Eye, ImagePlus, ImageUp, PencilLine, Rocket, TriangleAlert } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { msg } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import {
  errorMessage,
  formatBytes,
  formatFull,
  LANDING_ASSET_MAX_BYTES,
  LANDING_ASSET_TYPES,
  LANDING_PLACEHOLDERS,
  LANDING_STYLESHEET_HOSTS,
  LANDING_VIDEO_HOSTS,
  type Client,
  type LandingPlaceholder,
} from "@terminus/client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, Skeleton, QueryState } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { client, orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Badge, type BadgeTone } from "@/components/ui/badge";

type Landing = Client["landing"];
export type LandingVersion = NonNullable<Awaited<ReturnType<Landing["get"]>>["draft"]>;
export type LandingStatus = Awaited<ReturnType<Landing["list"]>>["items"][number];
export type LandingVersionSummary = Awaited<ReturnType<Landing["versions"]>>["items"][number];
type LandingAsset = Awaited<ReturnType<Landing["listAssets"]>>["items"][number];

const STATUS_LABELS: Record<LandingStatus["status"], MessageDescriptor> = {
  none: msg({ message: "Not started", context: "landing page status" }),
  draft: msg({ message: "Draft", context: "landing page status" }),
  published: msg({ message: "Published", context: "landing page status" }),
  changed: msg({ message: "Unpublished changes", context: "landing page status" }),
};
const STATUS_TONES: Record<LandingStatus["status"], BadgeTone> = { none: "neutral", draft: "neutral", published: "success", changed: "warning" };

export function StatusBadge({ status }: { status: LandingStatus["status"] }) {
  const { i18n } = useLingui();
  return <Badge tone={STATUS_TONES[status]}>{i18n._(STATUS_LABELS[status])}</Badge>;
}

/** An `<img>` tag for a URL, with the URL escaped for the attribute. */
export const imgTag = (url: string) => `<img src="${url.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}" alt="">`;

const copy = (text: string, done: string) =>
  navigator.clipboard?.writeText(text).then(
    () => toast({ message: done }),
    (e: unknown) => toast({ message: errorMessage(e), tone: "error" }),
  );

/** What sanitizing removed or changed when a version was saved (the API's own wording). */
export function SaveWarnings({ warnings, justSaved }: { warnings: string[]; justSaved: boolean }) {
  if (!warnings.length)
    return justSaved ? (
      <p className="flex items-center gap-2 rounded-xl border border-success/30 bg-success/10 p-3 text-sm text-success">
        <CheckCircle2 className="size-4 shrink-0" aria-hidden />
        <Trans>Draft saved. Nothing had to be removed or changed.</Trans>
      </p>
    ) : null;
  return (
    <div className="space-y-2 rounded-xl border border-warning/30 bg-warning/10 p-3 text-sm" role={justSaved ? "status" : undefined}>
      <p className="flex items-center gap-2 font-medium [&>svg]:text-warning">
        <TriangleAlert className="size-4 shrink-0" aria-hidden />
        {justSaved ? <Trans>Draft saved. Sanitizing changed the page:</Trans> : <Trans>When this draft was saved, sanitizing changed the page:</Trans>}
      </p>
      <ul className="list-disc space-y-1 pl-6">
        {warnings.map((w, i) => (
          <li key={i} className="break-words">
            {w}
          </li>
        ))}
      </ul>
    </div>
  );
}

const readBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

const isAssetType = (type: string): type is (typeof LANDING_ASSET_TYPES)[number] => (LANDING_ASSET_TYPES as readonly string[]).includes(type);

/** Images for landing pages: upload (sanitized SVG warnings shown), list with thumbnails, copy the URL or insert an `<img>` at the cursor. */
export function AssetPanel({ onInsert }: { onInsert: (snippet: string) => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const assets = useQuery(orpc.landing.listAssets.queryOptions());
  const max = formatBytes(LANDING_ASSET_MAX_BYTES);
  const upload = useMutation({
    mutationFn: async (file: File) => {
      if (!isAssetType(file.type)) throw new Error(t`Choose a PNG, JPEG, WebP, GIF, AVIF or SVG image.`);
      if (file.size > LANDING_ASSET_MAX_BYTES) throw new Error(t`This image is larger than ${max}.`);
      return client.landing.uploadAsset({ filename: file.name, contentType: file.type, dataBase64: await readBase64(file) });
    },
    onSuccess: () => {
      toast({ message: t`Image uploaded` });
      void queryClient.invalidateQueries({ queryKey: orpc.landing.listAssets.key() });
    },
    onSettled: () => {
      if (input.current) input.current.value = "";
    },
  });

  return (
    <section className="space-y-4 rounded-xl border p-5" aria-labelledby="landing-assets">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="landing-assets" className="text-h2 font-semibold">
            <Trans>Images</Trans>
          </h2>
          <p className="text-sm text-muted-foreground">
            <Trans>Upload images here and use their URLs in the page. Up to {max} each; SVG files are cleaned of scripts and external references.</Trans>
          </p>
        </div>
        <Button variant="outline" size="sm" disabled={upload.isPending} onClick={() => input.current?.click()}>
          <ImageUp /> {upload.isPending ? <Trans>Uploading…</Trans> : <Trans>Upload image</Trans>}
        </Button>
        <input
          ref={input}
          type="file"
          className="sr-only"
          tabIndex={-1}
          aria-label={t`Upload image`}
          accept={LANDING_ASSET_TYPES.join(",")}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) upload.mutate(file);
          }}
        />
      </div>
      {upload.error && <p className="text-sm text-destructive">{errorMessage(upload.error)}</p>}
      {upload.data && upload.data.warnings.length > 0 && (
        <div className="space-y-1 rounded-xl border border-warning/30 bg-warning/10 p-3 text-sm">
          <p className="font-medium">
            <Trans>The SVG was cleaned before it was stored:</Trans>
          </p>
          <ul className="list-disc pl-6">
            {upload.data.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      {!assets.data ? (
        <QueryState compact query={assets} skeleton={<Skeleton className="h-32 rounded-xl" />} />
      ) : assets.data.items.length === 0 ? (
        <EmptyState compact icon={ImagePlus} title={t`No images yet`} noAction="The upload button is above" />
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {assets.data.items.map((a) => (
            <AssetItem key={a.id} asset={a} onInsert={onInsert} />
          ))}
        </ul>
      )}
    </section>
  );
}

function AssetItem({ asset, onInsert }: { asset: LandingAsset; onInsert: (snippet: string) => void }) {
  const { t } = useLingui();
  return (
    <li className="flex gap-3 rounded-xl border p-2">
      <img src={asset.url} alt="" loading="lazy" className="size-16 shrink-0 rounded-lg border bg-muted object-contain" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="truncate text-sm font-medium" title={asset.filename}>
          {asset.filename}
        </p>
        <p className="text-meta text-muted-foreground">{formatBytes(asset.size)}</p>
        <div className="flex flex-wrap gap-1">
          <Button variant="ghost" size="sm" onClick={() => void copy(asset.url, t`URL copied`)}>
            <Copy /> <Trans>Copy URL</Trans>
          </Button>
          <Button variant="ghost" size="sm" onClick={() => onInsert(imgTag(asset.url))}>
            <ImagePlus /> <Trans>Insert</Trans>
          </Button>
        </div>
      </div>
    </li>
  );
}

/**
 * Saved versions, newest first. Any version can be previewed, loaded into the editor (as unsaved changes) or published
 * (a rollback, which also makes it the draft).
 */
export function VersionHistory({
  locale,
  previewId,
  inEditorId,
  dirty,
  loadingId,
  onPreview,
  onPublish,
  onLoad,
}: {
  locale: LandingVersion["locale"];
  previewId: string | null;
  /** The version the editor's content came from. */
  inEditorId: string | null;
  dirty: boolean;
  /** The version being fetched to load into the editor. */
  loadingId: string | null;
  onPreview: (id: string) => void;
  onPublish: (version: LandingVersionSummary) => void;
  onLoad: (id: string) => void;
}) {
  const { t, i18n } = useLingui();
  const versions = useQuery(orpc.landing.versions.queryOptions({ input: { locale } }));
  return (
    <section className="space-y-4 rounded-xl border p-5" aria-labelledby="landing-versions">
      <div>
        <h2 id="landing-versions" className="text-h2 font-semibold">
          <Trans>Version history</Trans>
        </h2>
        <p className="text-sm text-muted-foreground">
          <Trans>Every save is kept. Publishing an earlier version rolls the page back and makes that version the draft, so you can keep editing from it.</Trans>
        </p>
      </div>
      {!versions.data ? (
        <QueryState compact query={versions} skeleton={<Skeleton className="h-40 rounded-xl" />} />
      ) : versions.data.items.length === 0 ? (
        <EmptyState compact title={t`No versions saved yet`} noAction="Saving the editor makes the first one" />
      ) : (
        <ul className="divide-y rounded-xl border">
          {versions.data.items.map((v) => (
            <li key={v.id} className={cn("flex flex-wrap items-start gap-3 p-3", previewId === v.id && "bg-muted/50")}>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{formatFull(new Date(v.createdAt))}</span>
                  {v.isPublished && <Badge tone={STATUS_TONES.published}>{i18n._(STATUS_LABELS.published)}</Badge>}
                  {v.isDraft && <Badge tone={STATUS_TONES.draft}>{i18n._(STATUS_LABELS.draft)}</Badge>}
                  {inEditorId === v.id && (
                    <Badge>
                      <Trans>In the editor</Trans>
                    </Badge>
                  )}
                </div>
                <p className="text-meta text-muted-foreground">
                  {v.createdBy?.name ?? t`Unknown author`} · <Plural value={v.size} one="# character" other="# characters" />
                  {v.warnings.length > 0 && (
                    <>
                      {" · "}
                      <Plural value={v.warnings.length} one="# sanitizing change" other="# sanitizing changes" />
                    </>
                  )}
                </p>
                {v.note && <p className="text-sm break-words">{v.note}</p>}
              </div>
              <div className="flex flex-wrap gap-1">
                <Button variant="ghost" size="sm" aria-pressed={previewId === v.id} onClick={() => onPreview(v.id)}>
                  <Eye /> <Trans>Preview</Trans>
                </Button>
                {(inEditorId !== v.id || dirty) && (
                  <Button variant="ghost" size="sm" disabled={loadingId !== null} onClick={() => onLoad(v.id)}>
                    <PencilLine /> <Trans>Load into editor</Trans>
                  </Button>
                )}
                {!v.isPublished && (
                  <Button variant="ghost" size="sm" onClick={() => onPublish(v)}>
                    <Rocket /> {v.isDraft ? <Trans>Publish</Trans> : <Trans>Publish this version</Trans>}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** What each placeholder becomes, in the admin's language (the contract's English text is the source of truth for agents). */
const PLACEHOLDER_HELP: Record<LandingPlaceholder, MessageDescriptor> = {
  "{{waitlist_form}}": msg`The waitlist sign-up form. It works without JavaScript (class tm-waitlist-form); when the site is open it becomes a sign-up button instead.`,
  "{{courses}}": msg`Cards of the public courses (class tm-courses, each card tm-course-card).`,
  "{{brand.name}}": msg`The brand name.`,
  "{{brand.logo_url}}": msg`The brand logo URL (empty when there is none).`,
  "{{login_url}}": msg`The sign-in page.`,
  "{{signup_url}}": msg`The sign-up page.`,
  "{{year}}": msg`The current year.`,
  "{{locale}}": msg`The page's language code.`,
};

/** The MCP tools an AI agent uses to author landing pages: one per procedure, named `landing_<procedure>`. */
const MCP_TOOLS: Record<keyof Landing, MessageDescriptor> = {
  list: msg`Status of every language`,
  get: msg`The draft and published HTML of one language`,
  saveDraft: msg`Save a new draft`,
  publish: msg`Publish the draft or roll back to a version`,
  unpublish: msg`Take a language offline`,
  versions: msg`Version history`,
  version: msg`One version with its HTML`,
  preview: msg`Render a version as visitors see it`,
  uploadAsset: msg`Upload an image`,
  listAssets: msg`List uploaded images`,
};

const Code = ({ children }: { children: ReactNode }) => <code className="rounded bg-muted px-1 py-0.5 font-mono text-meta">{children}</code>;

/** Authoring rules: placeholders (click to insert), allowed hosts, what sanitizing does, and the MCP tools. */
export function HelpBox({ onInsert }: { onInsert: (snippet: string) => void }) {
  const { t, i18n } = useLingui();
  return (
    <details className="group rounded-xl border p-5" open>
      <summary className="cursor-pointer text-h2 font-semibold">
        <Trans>How to write the page</Trans>
      </summary>
      <div className="mt-4 space-y-5 text-sm">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <Trans>
              Paste a full HTML document or a fragment. The document's <Code>&lt;title&gt;</Code>, meta description, <Code>og:image</Code>, <Code>&lt;style&gt;</Code> blocks and allowed stylesheets are kept;
              the title, description and OG image fields above override them.
            </Trans>
          </li>
          <li>
            <Trans>
              Scripts, event handlers (<Code>onclick</Code> and the like), <Code>javascript:</Code> links, <Code>&lt;object&gt;</Code>, <Code>&lt;embed&gt;</Code> and forms that post to other sites are
              removed. The page is served without JavaScript, so build everything in HTML and CSS.
            </Trans>
          </li>
          <li>
            <Trans>
              Tailwind works: load the Tailwind CDN script in the document and the classes you use are compiled to plain CSS on the server. A <Code>&lt;style type="text/tailwindcss"&gt;</Code> block with
              @theme is honoured; a JavaScript tailwind.config is not.
            </Trans>
          </li>
          <li>
            <Trans>Stylesheets and fonts may come from:</Trans> {LANDING_STYLESHEET_HOSTS.map((h, i) => [i > 0 && ", ", <Code key={h}>{h}</Code>])}
          </li>
          <li>
            <Trans>Videos may be embedded with an iframe from:</Trans> {LANDING_VIDEO_HOSTS.map((h, i) => [i > 0 && ", ", <Code key={h}>{h}</Code>])}
          </li>
        </ul>

        <div className="space-y-2">
          <h3 className="font-medium">
            <Trans>Placeholders</Trans>
          </h3>
          <p className="text-muted-foreground">
            <Trans>Filled in when the page is served. Click one to insert it at the cursor. Unknown placeholders stay as text and are reported when you save.</Trans>
          </p>
          <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[auto_1fr]">
            {(Object.keys(LANDING_PLACEHOLDERS) as LandingPlaceholder[]).map((key) => (
              <div key={key} className="contents">
                <dt>
                  <button type="button" className="rounded font-mono text-meta text-primary hover:underline" title={t`Insert at the cursor`} onClick={() => onInsert(key)}>
                    {key}
                  </button>
                </dt>
                <dd className="text-muted-foreground">{i18n._(PLACEHOLDER_HELP[key])}</dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="space-y-2">
          <h3 className="font-medium">
            <Trans>Let an AI agent write it</Trans>
          </h3>
          <p className="text-muted-foreground">
            <Trans>An agent connected to this community over MCP with an admin key can author, preview and publish landing pages with these tools:</Trans>
          </p>
          <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
            {(Object.keys(MCP_TOOLS) as (keyof Landing)[]).map((name) => (
              <div key={name} className="contents">
                <dt>
                  <Code>landing_{name}</Code>
                </dt>
                <dd className="text-muted-foreground">{i18n._(MCP_TOOLS[name])}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </details>
  );
}
