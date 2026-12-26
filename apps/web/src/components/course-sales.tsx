import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ExternalLink, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Field } from "@/components/ui/field";
import { PlanEditor } from "@/components/plan-editor";
import { ImageUploadField } from "@/components/uploads";
import { Button } from "@/components/ui/button";
import { inputClass, selectClass } from "@/components/ui/input";
import { Skeleton, QueryState } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { orpc } from "@/lib/api";
import { commerce, commerceKeys, CURRENCIES, formatPrice, isModuleMissing, toMajor, toMinor } from "@/lib/commerce";
import type { CourseDetail } from "@/lib/courses";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const move = <T,>(list: T[], i: number, d: number) => {
  const next = [...list];
  [next[i], next[i + d]] = [next[i + d]!, next[i]!];
  return next;
};

/** Course editors: the public sales page (/learn/<slug>) — address, visibility, copy, outcomes and FAQ. */
export function CourseSalesPageSection({ course: c, onDone }: { course: CourseDetail; onDone?: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const sp = c.salesPage;
  const [form, setForm] = useState({
    slug: c.slug ?? "",
    publicSalesPage: sp.publicSalesPage,
    subtitle: sp.subtitle ?? "",
    coverUrl: c.coverUrl ?? "",
    previewVideoUrl: sp.previewVideoUrl ?? "",
    outcomes: sp.outcomes,
    instructorBio: sp.instructorBio ?? "",
    faq: sp.faq,
  });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const save = useMutation(
    orpc.courses.update.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries();
        toast({ message: t`Sales page saved` });
        onDone?.();
      },
    }),
  );
  const secret = c.visibility === "secret";
  const slug = form.slug.trim().toLowerCase();
  const slugError = slug && (slug.length > 80 || !SLUG.test(slug)) ? t`Use lowercase letters, numbers and single hyphens, up to 80 characters` : null;
  let videoError: string | null = null;
  if (form.previewVideoUrl.trim()) {
    try {
      new URL(form.previewVideoUrl.trim());
    } catch {
      videoError = t`Enter a full URL`;
    }
  }
  const outcomes = form.outcomes.map((o) => o.trim()).filter(Boolean);
  const faq = form.faq.map((f) => ({ question: f.question.trim(), answer: f.answer.trim() })).filter((f) => f.question || f.answer);
  const faqIncomplete = faq.some((f) => !f.question || !f.answer);
  const url = slug ? `${location.origin}/learn/${slug}` : null;

  return (
    <div className="space-y-4">
      <Field label={t`Page address`} hint={slugError ?? undefined}>
        <input className={inputClass} value={form.slug} maxLength={80} placeholder="my-course" onChange={(e) => set({ slug: e.target.value })} />
      </Field>
      {url && !slugError && (
        <a href={url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-meta text-primary break-all hover:underline">
          {url} <ExternalLink className="size-3 shrink-0" />
        </a>
      )}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" disabled={secret} checked={form.publicSalesPage && !secret} onChange={(e) => set({ publicSalesPage: e.target.checked })} />
        <span>
          <Trans>Public sales page</Trans>
          <span className="block text-meta text-muted-foreground">
            {secret ? (
              <Trans>Visitors who are not signed in can see it. Courses in secret spaces are never public, and this course is in a secret space.</Trans>
            ) : (
              <Trans>Visitors who are not signed in can see it. Courses in secret spaces are never public.</Trans>
            )}
          </span>
        </span>
      </label>
      <Field label={t`Subtitle`}>
        <input className={inputClass} value={form.subtitle} maxLength={300} onChange={(e) => set({ subtitle: e.target.value })} />
      </Field>
      <div className="space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Cover</Trans>
        </span>
        <ImageUploadField value={form.coverUrl} onChange={(coverUrl) => set({ coverUrl })} target={{ purpose: "cover", spaceId: c.id }} shape="wide" hint={t`2:1 recommended, up to 10 MB`} />
      </div>
      <Field label={t`Preview video URL`} hint={videoError ?? undefined}>
        <input className={inputClass} type="url" value={form.previewVideoUrl} placeholder="https://" onChange={(e) => set({ previewVideoUrl: e.target.value })} />
      </Field>
      <div className="space-y-2 text-sm">
        <span className="text-muted-foreground">
          <Trans>After this course you can</Trans>
        </span>
        {form.outcomes.map((o, i) => (
          <div key={i} className="flex gap-1">
            <input aria-label={t`Outcome ${i + 1}`} className={inputClass} value={o} maxLength={300} onChange={(e) => set({ outcomes: form.outcomes.map((x, j) => (j === i ? e.target.value : x)) })} />
            <Button variant="ghost" size="icon" aria-label={t`Delete`} onClick={() => set({ outcomes: form.outcomes.filter((_, j) => j !== i) })}>
              <Trash2 />
            </Button>
          </div>
        ))}
        {form.outcomes.length < 30 && (
          <Button variant="outline" size="sm" onClick={() => set({ outcomes: [...form.outcomes, ""] })}>
            <Plus /> <Trans>Add one</Trans>
          </Button>
        )}
      </div>
      <Field label={t`Instructor bio`}>
        <textarea className={inputClass} rows={4} maxLength={4000} value={form.instructorBio} onChange={(e) => set({ instructorBio: e.target.value })} />
      </Field>
      <div className="space-y-2 text-sm">
        <span className="text-muted-foreground">
          <Trans>FAQ</Trans>
        </span>
        {form.faq.map((f, i) => (
          <div key={i} className="space-y-1 rounded-lg border p-2">
            <div className="flex gap-1">
              <input aria-label={t`Question ${i + 1}`} className={inputClass} placeholder={t`Question`} maxLength={300} value={f.question} onChange={(e) => set({ faq: form.faq.map((x, j) => (j === i ? { ...x, question: e.target.value } : x)) })} />
              <Button variant="ghost" size="icon" aria-label={t`Move up`} disabled={i === 0} onClick={() => set({ faq: move(form.faq, i, -1) })}>
                <ArrowUp />
              </Button>
              <Button variant="ghost" size="icon" aria-label={t`Move down`} disabled={i === form.faq.length - 1} onClick={() => set({ faq: move(form.faq, i, 1) })}>
                <ArrowDown />
              </Button>
              <Button variant="ghost" size="icon" aria-label={t`Delete`} onClick={() => set({ faq: form.faq.filter((_, j) => j !== i) })}>
                <Trash2 />
              </Button>
            </div>
            <textarea aria-label={t`Answer ${i + 1}`} className={inputClass} placeholder={t`Answer`} rows={2} maxLength={4000} value={f.answer} onChange={(e) => set({ faq: form.faq.map((x, j) => (j === i ? { ...x, answer: e.target.value } : x)) })} />
          </div>
        ))}
        {form.faq.length < 30 && (
          <Button variant="outline" size="sm" onClick={() => set({ faq: [...form.faq, { question: "", answer: "" }] })}>
            <Plus /> <Trans>Add question</Trans>
          </Button>
        )}
        {faqIncomplete && <p className="text-meta text-destructive">
            <Trans>Every question needs an answer.</Trans>
          </p>}
      </div>
      {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
      <div className="flex justify-end">
        <Button
          disabled={save.isPending || !!slugError || !!videoError || faqIncomplete}
          onClick={() =>
            save.mutate({
              courseId: c.id,
              ...(slug ? { slug } : {}),
              publicSalesPage: form.publicSalesPage,
              subtitle: form.subtitle.trim() || null,
              coverUrl: form.coverUrl || null,
              previewVideoUrl: form.previewVideoUrl.trim() || null,
              outcomes,
              instructorBio: form.instructorBio.trim() || null,
              faq,
            })
          }
        >
          <Trans>Save</Trans>
        </Button>
      </div>
    </div>
  );
}

/** Community admins: the course's Stripe price (needs the commerce module). Renders nothing for others or without the module. */
export function CoursePriceSection({ course: c }: { course: CourseDetail }) {
  const { t } = useLingui();
  const me = useQuery(orpc.me.get.queryOptions());
  const prices = useQuery({ queryKey: commerceKeys.prices, queryFn: () => commerce.prices(), retry: false, enabled: me.data?.role === "admin" });
  if (me.data?.role !== "admin") {
    return (
      <p className="text-sm text-muted-foreground">
        <Trans>Only community admins can set a price.</Trans>
      </p>
    );
  }
  if (isModuleMissing(prices.error)) return <p className="text-sm text-muted-foreground">{t`Course sales are not enabled on this deployment.`}</p>;
  if (!prices.data) return <QueryState compact query={prices} skeleton={<Skeleton className="h-40 rounded-xl" />} />;
  const current = prices.data.items.find((p) => p.courseId === c.id) ?? null;
  return (
    <div className="space-y-6">
      <PriceForm key={current?.stripePriceId ?? "none"} course={c} current={current} />
      <CoursePlans course={c} />
    </div>
  );
}

/** The course's monthly and yearly subscription plans, beside (or instead of) its one-time price, in the deployment's currency. */
function CoursePlans({ course: c }: { course: CourseDetail }) {
  const plans = useQuery({ queryKey: commerceKeys.coursePlans(c.id), queryFn: () => commerce.coursePlans({ courseId: c.id }), retry: false });
  const account = useQuery({ queryKey: commerceKeys.account, queryFn: () => commerce.account(), retry: false });
  const currency = account.data?.currency ?? "usd";
  const cur = currency.toUpperCase();
  return (
    <div className="space-y-3 border-t pt-4">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">
          <Trans>Subscription plans</Trans>
        </h3>
        <p className="text-meta text-muted-foreground">
          <Trans>Let students subscribe monthly or yearly, as well as or instead of paying once. Subscribers can learn while their subscription is active. Plans are priced in {cur}, the currency set under Payments.</Trans>
        </p>
      </div>
      {!plans.data ? (
        <QueryState compact query={plans} skeleton={<Skeleton className="h-32 rounded-xl" />} />
      ) : account.isPending ? (
        <QueryState compact query={account} skeleton={<Skeleton className="h-32 rounded-xl" />} />
      ) : (
        <PlanEditor target={{ courseId: c.id }} intervals={["month", "year"]} plans={plans.data.items} currency={currency} />
      )}
    </div>
  );
}

function PriceForm({ course: c, current }: { course: CourseDetail; current: Awaited<ReturnType<typeof commerce.prices>>["items"][number] | null }) {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"amount" | "priceId">("amount");
  const [currency, setCurrency] = useState(current?.currency ?? "usd");
  const [amount, setAmount] = useState(current ? toMajor(current.amount, current.currency) : "");
  const [priceId, setPriceId] = useState("");
  const [promo, setPromo] = useState(current?.allowPromotionCodes ?? true);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const { t } = useLingui();
  const done = (message: string) => {
    void queryClient.invalidateQueries();
    toast({ message });
  };
  const makePaid = useMutation(orpc.courses.update.mutationOptions({ onSuccess: () => done(t`Access changed to paid`) }));
  const save = useMutation({ mutationFn: commerce.setPrice, onSuccess: () => done(t`Price saved`) });
  const remove = useMutation({ mutationFn: commerce.removePrice, onSuccess: () => done(t`Sales stopped`) });
  const minor = toMinor(amount, currency);
  const validPriceId = /^price_\w+$/.test(priceId.trim());

  return (
    <div className="space-y-4">
      {c.settings.access !== "paid" && (
        <div className="space-y-2 rounded-lg border border-dashed p-3 text-sm">
          <p>
            <Trans>To sell this course, first set "Who can learn" to "Paid" in the course settings.</Trans>
          </p>
          <Button size="sm" variant="outline" disabled={makePaid.isPending} onClick={() => makePaid.mutate({ courseId: c.id, access: "paid" })}>
            <Trans>Set to paid</Trans>
          </Button>
          {makePaid.error && <p className="text-destructive">{makePaid.error.message}</p>}
        </div>
      )}
      {current ? (
        <div className="space-y-1 rounded-lg bg-muted/50 p-3 text-sm">
          <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 font-semibold">
            <span>{formatPrice(current.amount, current.currency)}</span>
            {!current.active && (
              <span className="text-meta font-normal text-muted-foreground">
                <Trans>Not on sale</Trans>
              </span>
            )}
            {current.allowPromotionCodes && (
              <span className="text-meta font-normal text-muted-foreground">
                <Trans>Promotion codes allowed</Trans>
              </span>
            )}
          </p>
          <p className="text-meta break-all text-muted-foreground">
            <Trans>Product {current.stripeProductId ?? "—"} · Price {current.stripePriceId}</Trans>
          </p>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          <Trans>No price set yet.</Trans>
        </p>
      )}
      <div className="flex flex-wrap gap-x-3 gap-y-2 text-sm">
        <label className="flex items-center gap-1.5">
          <input type="radio" checked={mode === "amount"} onChange={() => setMode("amount")} /> <Trans>Enter an amount</Trans>
        </label>
        <label className="flex items-center gap-1.5">
          <input type="radio" checked={mode === "priceId"} onChange={() => setMode("priceId")} /> <Trans>Paste an existing price_id</Trans>
        </label>
      </div>
      {mode === "amount" ? (
        <div className="flex gap-2">
          <input aria-label={t`Amount`} className={inputClass} inputMode="decimal" placeholder="49.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <select aria-label={t`Currency`} className={selectClass} value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {CURRENCIES.map((cur) => (
              <option key={cur} value={cur}>
                {cur.toUpperCase()}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <input aria-label={t`Stripe price ID`} className={inputClass} placeholder="price_…" value={priceId} onChange={(e) => setPriceId(e.target.value)} />
      )}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={promo} onChange={(e) => setPromo(e.target.checked)} /> <Trans>Allow promotion codes</Trans>
      </label>
      <p className="text-meta text-muted-foreground">
        <Trans>Changing the amount creates a new Price in Stripe and archives the old one. Students who already bought are not affected.</Trans>
      </p>
      {(save.error || remove.error) && <p className="text-sm text-destructive">{(save.error ?? remove.error)!.message}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {current &&
          (confirmRemove ? (
            <>
              <span className="text-sm">
                <Trans>Stop selling this course?</Trans>
              </span>
              <Button variant="ghost" size="sm" onClick={() => setConfirmRemove(false)}>
                <Trans>Cancel</Trans>
              </Button>
              <Button variant="destructive" size="sm" disabled={remove.isPending} onClick={() => remove.mutate({ courseId: c.id })}>
                <Trans>Stop selling</Trans>
              </Button>
            </>
          ) : (
            <Button variant="outline" size="sm" onClick={() => setConfirmRemove(true)}>
              <Trans>Stop selling</Trans>
            </Button>
          ))}
        <Button
          disabled={save.isPending || (mode === "amount" ? minor === null : !validPriceId)}
          onClick={() =>
            save.mutate(mode === "amount" ? { courseId: c.id, amount: minor!, currency, allowPromotionCodes: promo } : { courseId: c.id, priceId: priceId.trim(), allowPromotionCodes: promo })
          }
        >
          <Trans>Save price</Trans>
        </Button>
      </div>
    </div>
  );
}
