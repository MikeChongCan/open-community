import { useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Check, TriangleAlert, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { type Client, formatDateTime } from "@terminus/client";
import { Button } from "@/components/ui/button";
import { inputClass, selectClass } from "@/components/ui/input";
import { ErrorState, Skeleton, QueryState } from "@/components/ui/states";
import { useSignInProviders } from "@/components/auth-form";
import { toast } from "@/components/ui/toast";
import { authClient, orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Badge, type BadgeTone } from "@/components/ui/badge";

export const Route = createFileRoute("/_app/admin/settings")({ component: InstanceSettingsPage });

type SettingsSectionOutput = Awaited<ReturnType<Client["settings"]["email"]["get"]>>;
type SettingItem = SettingsSectionOutput["items"][number];

const sourceLabels: Record<SettingItem["source"], MessageDescriptor> = { env: msg`Environment variable`, db: msg`Saved`, default: msg`Default`, unset: msg`Not set` };
const sourceTones: Record<SettingItem["source"], BadgeTone> = { env: "neutral", db: "success", default: "neutral", unset: "neutral" };
const when = (iso: string | null) => (iso ? formatDateTime(new Date(iso)) : "—");
/** "email.sesRegion" → "sesRegion", the field name `set` takes. */
const field = (key: string) => key.slice(key.indexOf(".") + 1);

/** Admin: instance configuration (email, file storage, Stripe, brand, live rooms). Environment variables win and are read-only here. */
function InstanceSettingsPage() {
  // The first section doubles as the permission check: non-admins get one FORBIDDEN error, not four.
  const email = useQuery({ ...orpc.settings.email.get.queryOptions(), retry: false });
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-title">
          <Trans>Instance settings</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>Email, file storage, payments, brand, live rooms, third-party sign-in and the public site's launch mode. Changes take effect right away. Items set by environment variables are read-only here; change them in your deployment config. You can also change settings from an MCP client.</Trans>
        </p>
      </div>
      {email.error ? (
        <ErrorState error={email.error} onRetry={() => email.refetch()} />
      ) : (
        <>
          <EmailSection />
          <StorageSection />
          <PaymentsSection />
          <BrandSection />
          <LiveSection />
          <SignInSection />
          <SiteSection />
          <RecentChanges />
        </>
      )}
    </div>
  );
}

function Section({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <section className="space-y-4 rounded-xl border p-4 sm:p-6">
      <div>
        <h2 className="text-h2 font-semibold">{title}</h2>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      {children}
    </section>
  );
}

/** Loading / error / form for one section; `save` sends only the changed fields. */
function SectionBody({
  query,
  queryKey,
  save,
}: {
  query: { data?: SettingsSectionOutput; error: unknown; isPending: boolean; refetch: () => unknown; dataUpdatedAt: number };
  queryKey: QueryKey;
  save: (patch: Record<string, string | null>) => Promise<SettingsSectionOutput>;
}) {
  if (!query.data) return <QueryState compact query={query} skeleton={<Skeleton className="h-48 rounded-xl" />} />;
  return <SettingsForm key={query.dataUpdatedAt} items={query.data.items} queryKey={queryKey} save={save} />;
}

function SettingsForm({ items, queryKey, save }: { items: SettingItem[]; queryKey: QueryKey; save: (patch: Record<string, string | null>) => Promise<SettingsSectionOutput> }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  // Non-secret fields start at their effective value; secrets start empty ("unchanged"), with the mask as placeholder.
  const initial = (i: SettingItem) => (i.kind === "secret" ? "" : (i.value ?? ""));
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(items.map((i) => [i.key, initial(i)])));
  const [cleared, setCleared] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const patch: Record<string, string | null> = {};
  for (const i of items) {
    if (i.readOnly) continue;
    if (cleared.has(i.key)) patch[field(i.key)] = null;
    else if (values[i.key] !== initial(i)) patch[field(i.key)] = values[i.key] === "" ? null : values[i.key]!;
  }
  const changed = Object.keys(patch).length > 0;

  const submit = async () => {
    setError(null);
    setPending(true);
    try {
      const next = await save(patch);
      queryClient.setQueryData(queryKey, next);
      await queryClient.invalidateQueries({ queryKey: orpc.settings.audit.key() });
      toast({ message: t`Settings saved` });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  };

  const set = (key: string, value: string) => {
    setValues((v) => ({ ...v, [key]: value }));
    setCleared((c) => {
      const next = new Set(c);
      next.delete(key);
      return next;
    });
  };
  const clear = (key: string) => setCleared((c) => new Set(c).add(key));

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed) void submit();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {items.map((i) => (
          <SettingField key={i.key} item={i} value={values[i.key] ?? ""} cleared={cleared.has(i.key)} onChange={(v) => set(i.key, v)} onClear={() => clear(i.key)} />
        ))}
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end">
        <Button type="submit" disabled={!changed || pending}>
          <Trans>Save</Trans>
        </Button>
      </div>
    </form>
  );
}

function SettingField({ item, value, cleared, onChange, onClear }: { item: SettingItem; value: string; cleared: boolean; onChange: (v: string) => void; onClear: () => void }) {
  const { t } = useLingui();
  const id = `setting-${item.key}`;
  const disabled = item.readOnly;
  let control: ReactNode;
  if (item.kind === "boolean") {
    control = (
      <label className="flex h-9 items-center gap-2 text-sm">
        <input id={id} type="checkbox" disabled={disabled} checked={value === "true"} onChange={(e) => onChange(e.target.checked ? "true" : "false")} />
        {value === "true" ? t`On` : t`Off`}
      </label>
    );
  } else if (item.kind === "enum") {
    const options = item.options ?? [];
    control = (
      <select id={id} className={`${selectClass} w-full`} disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)}>
        {(value === "" || !options.includes(value)) && <option value={value}>{value || t`Not set`}</option>}
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  } else {
    const type = item.kind === "secret" ? "password" : item.kind === "url" ? "url" : item.kind === "email" ? "email" : item.kind === "integer" ? "number" : "text";
    control = (
      <input
        id={id}
        className={inputClass}
        type={type}
        autoComplete={item.kind === "secret" ? "new-password" : "off"}
        disabled={disabled}
        maxLength={4096}
        placeholder={item.kind === "secret" ? (cleared ? t`Will be cleared` : item.isSet ? (item.value ?? t`Set`) : t`Not set`) : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }

  return (
    <div className={cn("space-y-1.5 text-sm", item.kind === "secret" || item.kind === "url" ? "sm:col-span-2" : "")}>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="min-w-0 font-medium break-words">
          {item.label}
        </label>
        <Badge tone={sourceTones[item.source]}>{t(sourceLabels[item.source])}</Badge>
        {item.source === "db" && !item.readOnly && (
          <button type="button" className="ml-auto text-meta text-muted-foreground underline-offset-2 hover:underline disabled:opacity-50" disabled={cleared} onClick={onClear}>
            {cleared ? t`Cleared when you save` : t`Clear saved value`}
          </button>
        )}
      </div>
      {control}
      {item.readOnly ? (
        <p className="text-meta text-muted-foreground">
          <Trans>
            Set by environment variable <code>{item.env}</code>
          </Trans>
        </p>
      ) : (
        <p className="text-meta text-muted-foreground">
          {item.description}
          {item.description ? " · " : ""}
          <Trans>
            Environment variable <code>{item.env}</code>
          </Trans>
          {item.updatedAt && <ChangedAt at={when(item.updatedAt)} />}
        </p>
      )}
    </div>
  );
}

const Result = ({ ok, children }: { ok: boolean; children: ReactNode }) => (
  <div role="status" className={cn("space-y-2 rounded-lg p-3 text-sm", ok ? "bg-success/10" : "bg-destructive/10")}>
    {children}
  </div>
);
const OkIcon = ({ ok }: { ok: boolean }) => (ok ? <Check className="inline size-4 text-success" /> : <X className="inline size-4 text-destructive" />);

function EmailSection() {
  const { t } = useLingui();
  const query = useQuery({ ...orpc.settings.email.get.queryOptions(), retry: false });
  const save = useMutation(orpc.settings.email.set.mutationOptions());
  const session = authClient.useSession();
  const [to, setTo] = useState<string | null>(null);
  const recipient = to ?? session.data?.user.email ?? "";
  const test = useMutation(orpc.settings.email.test.mutationOptions());
  return (
    <Section title={t`Email`} description={t`The email service for sign-in codes, notifications and digests: log (writes to the log only), Resend, Amazon SES or SMTP.`}>
      <SectionBody query={query} queryKey={orpc.settings.email.get.queryKey()} save={(patch) => save.mutateAsync(patch as never)} />
      <div className="space-y-3 border-t pt-4">
        <h3 className="text-sm font-semibold">
          <Trans>Send a test email</Trans>
        </h3>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            test.mutate({ to: recipient });
          }}
        >
          <input aria-label={t`Recipient email`} className={`${inputClass} min-w-0 max-w-sm flex-1 basis-48`} type="email" required placeholder={t`Recipient email`} value={recipient} onChange={(e) => setTo(e.target.value)} />
          <Button type="submit" variant="outline" disabled={test.isPending || !recipient}>
            {test.isPending ? t`Sending…` : t`Send test email`}
          </Button>
        </form>
        {test.error && <p className="text-sm text-destructive">{test.error.message}</p>}
        {test.data && (
          <Result ok={test.data.ok}>
            <div>
              <OkIcon ok={test.data.ok} /> <EmailResult ok={test.data.ok} provider={test.data.provider} from={test.data.from ?? null} />
            </div>
            {test.data.messageId && (
              <div className="text-meta text-muted-foreground">
                <Trans>Message ID: <code>{test.data.messageId}</code></Trans>
              </div>
            )}
            {test.data.error && (
              <div className="text-meta">
                <code>{test.data.error.code}</code>：{test.data.error.message}
              </div>
            )}
          </Result>
        )}
      </div>
    </Section>
  );
}

function StorageSection() {
  const { t } = useLingui();
  const query = useQuery({ ...orpc.settings.storage.get.queryOptions(), retry: false });
  const save = useMutation(orpc.settings.storage.set.mutationOptions());
  const test = useMutation(orpc.settings.storage.test.mutationOptions());
  return (
    <Section title={t`File storage`} description={t`Where uploaded images and files are stored: local disk, or S3-compatible storage (RustFS, SeaweedFS, MinIO, R2, S3). Existing files aren't moved when you change this.`}>
      <SectionBody query={query} queryKey={orpc.settings.storage.get.queryKey()} save={(patch) => save.mutateAsync(patch as never)} />
      <div className="space-y-3 border-t pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">
            <Trans>Test storage</Trans>
          </h3>
          <Button variant="outline" size="wrap" disabled={test.isPending} onClick={() => test.mutate()}>
            {test.isPending ? t`Testing…` : t`Write, read and delete a test file`}
          </Button>
        </div>
        {test.error && <p className="text-sm text-destructive">{test.error.message}</p>}
        {test.data && (
          <Result ok={test.data.ok}>
            <div>
              <OkIcon ok={test.data.ok} /> {test.data.ok ? t`Storage works` : t`Storage test failed`} · {test.data.driver}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-meta">
                <thead className="text-left text-muted-foreground">
                  <tr>
                    <th className="py-1 pr-3 font-medium">
                      <Trans>Step</Trans>
                    </th>
                    <th className="py-1 pr-3 font-medium">
                      <Trans>Result</Trans>
                    </th>
                    <th className="py-1 pr-3 font-medium">
                      <Trans>Duration</Trans>
                    </th>
                    <th className="py-1 font-medium">
                      <Trans>Error</Trans>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {test.data.steps.map((s) => (
                    <tr key={s.name} className="border-t border-foreground/10">
                      <td className="py-1 pr-3 font-mono">{s.name}</td>
                      <td className="py-1 pr-3">
                        <OkIcon ok={s.ok} />
                      </td>
                      <td className="py-1 pr-3">{Math.round(s.ms)} ms</td>
                      <td className="py-1 break-all">{s.error ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="text-meta">
              CORS:{" "}
              {test.data.cors.checked ? (
                <>
                  <OkIcon ok={test.data.cors.allowed === true} /> <CorsResult allowed={test.data.cors.allowed === true} origin={test.data.cors.origin ?? null} />
                </>
              ) : (
                t`Not checked`
              )}{" "}
              · {test.data.cors.detail}
            </div>
          </Result>
        )}
      </div>
    </Section>
  );
}

function PaymentsSection() {
  const { t } = useLingui();
  const query = useQuery({ ...orpc.settings.payments.get.queryOptions(), retry: false });
  const save = useMutation(orpc.settings.payments.set.mutationOptions());
  const test = useMutation(orpc.settings.payments.test.mutationOptions());
  return (
    <Section title={t`Payments (Stripe)`} description={t`Stripe keys for paid courses and memberships. A restricted key (rk_…) is recommended.`}>
      <SectionBody query={query} queryKey={orpc.settings.payments.get.queryKey()} save={(patch) => save.mutateAsync(patch as never)} />
      <div className="space-y-3 border-t pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">
            <Trans>Test Stripe key</Trans>
          </h3>
          <Button variant="outline" size="sm" disabled={test.isPending} onClick={() => test.mutate()}>
            {test.isPending ? t`Testing…` : t`Check key`}
          </Button>
        </div>
        {test.error && <p className="text-sm text-destructive">{test.error.message}</p>}
        {test.data && (
          <Result ok={test.data.ok}>
            <div>
              <OkIcon ok={test.data.ok} /> {test.data.ok ? t`Key works` : t`Key doesn't work`}
              {test.data.mode && ` · ${test.data.mode === "live" ? t`Live mode` : t`Test mode`}`}
              {test.data.keyType && ` · ${test.data.keyType === "restricted" ? t`Restricted key` : t`Secret key`}`}
              {` · ${test.data.webhookSecretSet ? t`Webhook secret set` : t`Webhook secret not set`}`}
            </div>
            {test.data.error && (
              <div className="text-meta">
                <code>{test.data.error.code}</code>：{test.data.error.message}
              </div>
            )}
          </Result>
        )}
      </div>
    </Section>
  );
}

function BrandSection() {
  const { t } = useLingui();
  const query = useQuery({ ...orpc.settings.brand.get.queryOptions(), retry: false });
  const save = useMutation(orpc.settings.brand.set.mutationOptions());
  return (
    <Section title={t`Brand`} description={t`The instance name, support email and logo shown in emails and system pages.`}>
      <SectionBody query={query} queryKey={orpc.settings.brand.get.queryKey()} save={(patch) => save.mutateAsync(patch as never)} />
    </Section>
  );
}

function SiteSection() {
  const { t } = useLingui();
  const query = useQuery({ ...orpc.settings.site.get.queryOptions(), retry: false });
  const save = useMutation(orpc.settings.site.set.mutationOptions());
  return (
    <Section
      title={t`Public site`}
      description={t`Launch mode: open lets anyone sign up; waitlist means new accounts need a waitlist invitation (existing members can always sign in). To email everyone still waiting when you open, switch on the Waitlist page instead.`}
    >
      <SectionBody query={query} queryKey={orpc.settings.site.get.queryKey()} save={(patch) => save.mutateAsync(patch as never)} />
      <p className="text-sm">
        <Link to="/admin/waitlist" className="text-accent-foreground underline-offset-2 hover:underline">
          <Trans>Manage the waitlist</Trans>
        </Link>
      </p>
    </Section>
  );
}

function LiveSection() {
  const { t } = useLingui();
  const query = useQuery({ ...orpc.settings.live.get.queryOptions(), retry: false });
  const save = useMutation(orpc.settings.live.set.mutationOptions());
  const test = useMutation(orpc.settings.live.test.mutationOptions());
  return (
    <Section
      title={t`Live rooms (LiveKit)`}
      description={t`With a LiveKit server URL and keys, new live rooms run through LiveKit, with adjustable audience and on-stage guest limits. Without them, live rooms connect browsers directly, with up to 6 people and 1 guest.`}
    >
      <SectionBody query={query} queryKey={orpc.settings.live.get.queryKey()} save={(patch) => save.mutateAsync(patch as never)} />
      <div className="space-y-3 border-t pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">
            <Trans>Test connection</Trans>
          </h3>
          <Button variant="outline" size="sm" disabled={test.isPending} onClick={() => test.mutate()}>
            {test.isPending ? t`Testing…` : t`Check server`}
          </Button>
        </div>
        {test.error && <p className="text-sm text-destructive">{test.error.message}</p>}
        {test.data && (
          <Result ok={test.data.ok}>
            <div>
              <OkIcon ok={test.data.ok} />{" "}
              {test.data.ok ? (
                <>
                  {t`LiveKit works`}
                  {` · ${test.data.transport === "livekit" ? t`Live rooms started now will use LiveKit` : t`Live rooms started now will connect browsers directly`}`}
                  {test.data.rooms !== null && <RoomCount count={test.data.rooms} />}
                </>
              ) : (
                <Trans>LiveKit isn't available. Live rooms started now will connect browsers directly (up to 6 people).</Trans>
              )}
            </div>
            {test.data.lastWebhookAt ? (
              <div className="text-meta">
                <Trans>Last webhook from LiveKit: {when(test.data.lastWebhookAt)}</Trans>
              </div>
            ) : (
              test.data.ok && (
                <div className="text-meta">
                  <TriangleAlert className="mr-1 inline size-3.5 text-warning" aria-hidden />
                  <Trans>LiveKit hasn't sent a webhook yet. Without webhooks, removed people can rejoin for up to 5 minutes — check the webhook URL in LiveKit.</Trans>
                </div>
              )
            )}
            {test.data.error && (
              <div className="text-meta">
                <code>{test.data.error.code}</code>：{test.data.error.message}
              </div>
            )}
          </Result>
        )}
      </div>
    </Section>
  );
}

function SignInSection() {
  const { t } = useLingui();
  const query = useQuery({ ...orpc.settings.auth.get.queryOptions(), retry: false });
  const save = useMutation(orpc.settings.auth.set.mutationOptions());
  const providers = useSignInProviders();
  const queryClient = useQueryClient();
  const callbackBase = (query.data?.callbackBase ?? window.location.origin).replace(/\/+$/, "");
  const callback = (id: string) => `${callbackBase}/api/auth/callback/${id}`;
  const googleCallback = callback("google");
  const appleCallback = callback("apple");
  return (
    <Section
      title={t`Google / Apple sign-in`}
      description={t`Once a provider's credentials are complete, its button appears on the sign-in page; clear them to turn it off. A third-party account can claim a pre-created (invited or imported) member profile only if the provider has verified its email.`}
    >
      <ul className="space-y-1 text-sm text-muted-foreground">
        <li>
          <Trans>
            Google: create a "Web application" OAuth client in Google Cloud and set the redirect URI to <code className="break-all">{googleCallback}</code>
          </Trans>
        </li>
        <li>
          <Trans>
            Apple (web): the Services ID, Team ID, Sign in with Apple key ID and .p8 private key; set the callback URL to <code className="break-all">{appleCallback}</code>. The server signs and renews the client secret automatically.
          </Trans>
        </li>
        <li>
          <Trans>Apple (in the iOS app): only the app's Bundle ID.</Trans>
        </li>
        <li>
          <Trans>
            Apple "Hide My Email": register your sending domain and From address in Apple Developer (Certificates, Identifiers &amp; Profiles → Services → Sign in with Apple for Email Communication) with SPF/DKIM passing, and re-check if you change email providers. Register Stripe's custom sending domain too if Stripe sends receipts from your domain.
          </Trans>
        </li>
      </ul>
      {providers.data && (
        <p className="text-sm">
          <ProviderStatus google={providers.data.google} apple={providers.data.apple} appleNative={providers.data.appleNative} />
        </p>
      )}
      {providers.data?.google && !providers.data.apple && !providers.data.appleNative && (
        <p role="note" className="rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <Trans>Only Google is set up, so the iOS app hides Google sign-in (App Store guideline 4.8 requires Sign in with Apple next to it). Add Apple below, at least the iOS app's Bundle ID.</Trans>
        </p>
      )}
      <SectionBody
        query={query}
        queryKey={orpc.settings.auth.get.queryKey()}
        save={async (patch) => {
          const saved = await save.mutateAsync(patch as never);
          await queryClient.invalidateQueries({ queryKey: ["public", "sign-in-providers"] });
          return saved;
        }}
      />
    </Section>
  );
}

const viaLabels: Record<string, MessageDescriptor> = { app: msg`Web`, web: msg`Web`, mcp: msg`MCP`, api: msg`API` };
const actionLabels: Record<string, MessageDescriptor> = { set: msg`Changed`, clear: msg`Cleared`, update: msg`Changed` };

function RecentChanges() {
  const { t } = useLingui();
  const audit = useQuery({ ...orpc.settings.audit.queryOptions({ input: { limit: 20 } }), retry: false });
  return (
    <section className="space-y-3">
      <h2 className="text-h2 font-semibold">
        <Trans>Recent changes</Trans>
      </h2>
      <p className="text-sm text-muted-foreground">
        <Trans>Only who changed which item and when is recorded, never the values.</Trans>
      </p>
      {!audit.data && <QueryState compact query={audit} skeleton={<Skeleton className="h-24 rounded-xl" />} />}
      {audit.data && audit.data.items.length === 0 && <p className="text-sm text-muted-foreground"><Trans>No changes yet.</Trans></p>}
      {audit.data && audit.data.items.length > 0 && (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-meta text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium whitespace-nowrap">
                  <Trans>Setting</Trans>
                </th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">
                  <Trans>Action</Trans>
                </th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">
                  <Trans>Via</Trans>
                </th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">
                  <Trans>Changed by</Trans>
                </th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">
                  <Trans>Time</Trans>
                </th>
              </tr>
            </thead>
            <tbody>
              {audit.data.items.map((e) => (
                <tr key={e.id} className="border-t">
                  <td className="px-3 py-2 font-mono text-meta">{e.key}</td>
                  <td className="px-3 py-2">{actionLabels[e.action] ? t(actionLabels[e.action]!) : e.action}</td>
                  <td className="px-3 py-2">
                    {viaLabels[e.via] ? t(viaLabels[e.via]!) : e.via}
                    {e.clientId && <span className="block truncate text-meta text-muted-foreground">{e.clientId}</span>}
                  </td>
                  <td className="px-3 py-2">{e.actorName ?? "—"}</td>
                  <td className="px-3 py-2 text-meta whitespace-nowrap text-muted-foreground">{when(e.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ChangedAt({ at }: { at: string }) {
  return (
    <>
      {" · "}
      <Trans>changed {at}</Trans>
    </>
  );
}

function EmailResult({ ok, provider, from }: { ok: boolean; provider: string; from: string | null }) {
  if (from) return ok ? <Trans>Sent · service {provider} · from {from}</Trans> : <Trans>Failed to send · service {provider} · from {from}</Trans>;
  return ok ? <Trans>Sent · service {provider}</Trans> : <Trans>Failed to send · service {provider}</Trans>;
}

function CorsResult({ allowed, origin }: { allowed: boolean; origin: string | null }) {
  if (origin) return allowed ? <Trans>Direct browser uploads allowed (origin {origin})</Trans> : <Trans>Direct browser uploads not allowed (origin {origin})</Trans>;
  return allowed ? <Trans>Direct browser uploads allowed</Trans> : <Trans>Direct browser uploads not allowed</Trans>;
}

function RoomCount({ count }: { count: number }) {
  return (
    <>
      {" · "}
      <Plural value={count} one="# room on the server" other="# rooms on the server" />
    </>
  );
}

function ProviderStatus({ google, apple, appleNative }: { google: boolean; apple: boolean; appleNative: boolean }) {
  const { t } = useLingui();
  const on = t({ message: "On", context: "sign-in provider" });
  const off = t({ message: "Off", context: "sign-in provider" });
  const googleState = google ? on : off;
  const appleState = apple ? on : off;
  const nativeState = appleNative ? on : off;
  return (
    <Trans>
      Sign-in page now: Google {googleState} · Apple web {appleState} · Apple in-app {nativeState}
    </Trans>
  );
}
