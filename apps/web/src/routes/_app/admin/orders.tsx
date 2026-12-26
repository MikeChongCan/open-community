import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Download, ExternalLink, Receipt } from "lucide-react";
import { useState } from "react";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { intlTag, formatDateTime } from "@terminus/client";
import { Button } from "@/components/ui/button";
import { selectClass } from "@/components/ui/input";
import { EmptyState, Skeleton, QueryState } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { commerce, commerceKeys, isModuleMissing, ORDER_STATUS_LABELS, ORDER_STATUS_TONES, ORDER_STATUSES, REVIEW_REASON_LABELS, UNKNOWN_REVIEW_REASON, toMajor, type Order, type OrderStatus } from "@/lib/commerce";
import { downloadCsv } from "@/lib/courses";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

export const Route = createFileRoute("/_app/admin/orders")({ component: OrdersPage });

const LIMIT = 50;
const HEADERS = [msg`Time`, msg`Buyer`, msg({ message: "Item", context: "order column" }), msg`Amount`, msg`Status`, null, msg`Receipt`, null];

/** Admin: course orders with filters, CSV export, retrying stuck orders and reconciling with Stripe. */
function OrdersPage() {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const [courseId, setCourseId] = useState("");
  const [status, setStatus] = useState<OrderStatus | "">("");
  const [offset, setOffset] = useState(0);
  const [days, setDays] = useState(3);
  const filter = { ...(courseId ? { courseId } : {}), ...(status ? { status } : {}) };
  const orders = useQuery({ queryKey: commerceKeys.orders({ ...filter, limit: LIMIT, offset }), queryFn: () => commerce.orders({ ...filter, limit: LIMIT, offset }), retry: false, placeholderData: keepPreviousData });
  const prices = useQuery({ queryKey: commerceKeys.prices, queryFn: () => commerce.prices(), retry: false });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: commerceKeys.all });
  const exportCsv = useMutation({ mutationFn: () => commerce.exportOrders(filter), onSuccess: (r) => downloadCsv(r.filename, r.csv), onError: (e) => toast({ message: e.message }) });
  const retry = useMutation({
    mutationFn: (orderId: string) => commerce.retryOrder({ orderId }),
    onSuccess: (o) => {
      const status = i18n._(ORDER_STATUS_LABELS[o.status]);
      toast({ message: t`The order is now "${status}"` });
      void invalidate();
    },
    onError: (e) => toast({ message: e.message }),
  });
  const reconcile = useMutation({
    mutationFn: () => commerce.reconcile({ days }),
    onSuccess: (r) => {
      const checked = r.checked;
      const fulfilled = r.fulfilled;
      toast({ message: t`Checked ${checked}, fulfilled ${fulfilled}` });
      void invalidate();
    },
    onError: (e) => toast({ message: e.message }),
  });

  if (orders.error && isModuleMissing(orders.error)) return <EmptyState icon={Receipt} title={t`Course sales aren't enabled on this deployment`} noAction="Only the operator can install a module" />;

  const courses = new Map<string, string>();
  for (const p of prices.data?.items ?? []) courses.set(p.courseId, p.courseName);
  for (const o of orders.data?.items ?? []) if (o.course.id) courses.set(o.course.id, o.course.name);
  const total = orders.data?.total ?? 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-title">
          <Trans>Orders</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>Stripe orders for courses and groups. Access opens automatically after payment; orders marked "Needs review" need someone to look before retrying. Subscription renewals are billed in Stripe and are not listed here.</Trans>
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label={t`Course`} className={cn(selectClass, "w-auto max-w-full")} value={courseId} onChange={(e) => (setCourseId(e.target.value), setOffset(0))}>
          <option value="">{t`All courses`}</option>
          {[...courses].map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <select aria-label={t`Status`} className={cn(selectClass, "w-auto max-w-full")} value={status} onChange={(e) => (setStatus(e.target.value as OrderStatus | ""), setOffset(0))}>
          <option value="">{t`All statuses`}</option>
          {ORDER_STATUSES.map((s) => (
            <option key={s} value={s}>
              {i18n._(ORDER_STATUS_LABELS[s])}
            </option>
          ))}
        </select>
        <Button variant="outline" size="sm" disabled={exportCsv.isPending} onClick={() => exportCsv.mutate()}>
          <Download /> <Trans>Export CSV</Trans>
        </Button>
        <span className="flex flex-wrap items-center gap-1.5 text-sm sm:ml-auto">
          <label className="flex items-center gap-1.5">
            <Trans>
              Reconcile the last{" "}
              <input type="number" min={1} max={30} className="w-16 rounded-lg border border-input bg-transparent px-2 py-1" value={days} onChange={(e) => setDays(Math.min(30, Math.max(1, Number(e.target.value) || 1)))} /> days
            </Trans>
          </label>
          <Button variant="outline" size="sm" disabled={reconcile.isPending} onClick={() => reconcile.mutate()}>
            <Trans>Reconcile</Trans>
          </Button>
        </span>
      </div>
      {!orders.data ? (
        <QueryState query={orders} skeleton={<Skeleton className="h-64 rounded-xl" />} />
      ) : orders.data.items.length === 0 ? (
        <EmptyState icon={Receipt} title={t`No orders yet`} noAction="Orders arrive when a member pays" />
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[900px] text-sm">
            <thead className="bg-muted/50 text-left text-meta text-muted-foreground">
              <tr>
                {HEADERS.map((h, i) => (
                  <th key={i} className="px-3 py-2 font-medium whitespace-nowrap">
                    {h ? t(h) : i === 5 ? "Stripe" : ""}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {orders.data.items.map((o) => (
                <OrderRow key={o.id} o={o} retrying={retry.isPending && retry.variables === o.id} onRetry={() => retry.mutate(o.id)} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="text-muted-foreground">
            <Plural value={total} one="# order" other="# orders" />
          </span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - LIMIT))}>
              <Trans>Previous</Trans>
            </Button>
            <Button variant="outline" size="sm" disabled={offset + LIMIT >= total} onClick={() => setOffset(offset + LIMIT)}>
              <Trans>Next</Trans>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function OrderRow({ o, retrying, onRetry }: { o: Order; retrying: boolean; onRetry: () => void }) {
  const { i18n } = useLingui();
  const refunded = new Intl.NumberFormat(intlTag(), { style: "currency", currency: o.currency.toUpperCase() }).format(Number(toMajor(o.amountRefunded, o.currency)));
  return (
    <tr className="align-top">
      <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">{formatDateTime(new Date(o.createdAt))}</td>
      <td className="px-3 py-2">
        <div className="flex items-center gap-1.5">
          {o.buyer.displayName ?? o.buyer.email ?? "—"}
          {o.guest && <Badge>
              <Trans>Guest</Trans>
            </Badge>}
        </div>
        {o.buyer.displayName && o.buyer.email && <div className="text-meta text-muted-foreground">{o.buyer.email}</div>}
      </td>
      <td className="max-w-[220px] px-3 py-2">
        <div className="break-words">{o.group ? o.group.name : o.course.name}</div>
        <div className="mt-1 flex flex-wrap gap-1">
          {o.group && (
            <Badge>
              <Trans context="order item">Group</Trans>
            </Badge>
          )}
          <Badge>
            {o.mode === "subscription" ? <Trans context="order mode">Subscription</Trans> : <Trans context="order mode">One-time</Trans>}
          </Badge>
        </div>
      </td>

      <td className="px-3 py-2 whitespace-nowrap">
        {o.priceDisplay}
        {o.amountRefunded > 0 && (
          <div className="text-meta text-muted-foreground">
            <Trans>Refunded {refunded}</Trans>
          </div>
        )}
      </td>
      <td className="px-3 py-2">
        <div className="flex flex-wrap gap-1">
          <Badge tone={ORDER_STATUS_TONES[o.status]}>{i18n._(ORDER_STATUS_LABELS[o.status])}</Badge>
          {!o.livemode && <Badge>
              <Trans context="Stripe mode">Test</Trans>
            </Badge>}
        </div>
        {o.status === "needs_review" && o.reviewReason && (
          <div className="mt-1 text-meta text-destructive">
            {REVIEW_REASON_LABELS[o.reviewReason] ? i18n._(REVIEW_REASON_LABELS[o.reviewReason]!) : <span title={o.reviewReason}>{i18n._(UNKNOWN_REVIEW_REASON)}</span>}
          </div>
        )}
      </td>
      <td className="px-3 py-2">
        {o.stripeUrl && (
          <a href={o.stripeUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 whitespace-nowrap text-primary hover:underline">
            <Trans>View</Trans> <ExternalLink className="size-3 shrink-0" />
          </a>
        )}
      </td>
      <td className="px-3 py-2">
        {o.receiptUrl && (
          <a href={o.receiptUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 whitespace-nowrap text-primary hover:underline">
            <Trans>Receipt</Trans> <ExternalLink className="size-3 shrink-0" />
          </a>
        )}
      </td>
      <td className="px-3 py-2">
        {o.status === "needs_review" && (
          <Button variant="outline" size="sm" disabled={retrying} onClick={onRetry}>
            <Trans>Try again</Trans>
          </Button>
        )}
      </td>
    </tr>
  );
}
