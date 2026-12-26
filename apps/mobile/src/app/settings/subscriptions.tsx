import { useLingui } from "@lingui/react/macro";
import { formatDate, formatList } from "@terminus/client";
import { Stack } from "expo-router";
import { useMySubscriptions, type MySubscription } from "@/lib/commerce";
import { knownSubscriptionStatus, subscriptionDateLine } from "@/lib/subscriptions";
import { SettingsForm, SettingsSection, SettingsText, SettingsValue } from "@/components/settings-form";
import { SkeletonRows } from "@/components/ui";

/**
 * Subscriptions (commerce-stripe): what each gives, its status and its renewal or end date. Read only: the app never
 * sells, so there is no manage, cancel or billing link here (App Store 3.1.1).
 */
export default function Subscriptions() {
  const { t } = useLingui();
  const { items, query } = useMySubscriptions();
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: t`Subscriptions` }} />
      {!items ? (
        <SkeletonRows of={query} />
      ) : (
        <SettingsForm>
          <SettingsSection>
            {items.length === 0 && <SettingsText>{t`You don't have any subscriptions.`}</SettingsText>}
            {items.map((sub) => (
              <SubscriptionRow key={sub.subscriptionId} sub={sub} />
            ))}
          </SettingsSection>
        </SettingsForm>
      )}
    </>
  );
}

function SubscriptionRow({ sub }: { sub: MySubscription }) {
  const { t } = useLingui();
  const known = knownSubscriptionStatus(sub.status);
  const statuses = {
    active: t({ message: "Active", context: "subscription status" }),
    trialing: t({ message: "Trial", context: "subscription status" }),
    past_due: t({ message: "Past due", context: "subscription status" }),
    canceled: t({ message: "Canceled", context: "subscription status" }),
    unpaid: t({ message: "Unpaid", context: "subscription status" }),
    incomplete: t({ message: "Incomplete", context: "subscription status" }),
    incomplete_expired: t({ message: "Expired", context: "subscription status" }),
    paused: t({ message: "Paused", context: "subscription status" }),
  };
  const status = known ? statuses[known] : sub.status;
  const line = subscriptionDateLine(sub);
  const date = line ? formatDate(line.date) : "";
  const when =
    line?.kind === "grace"
      ? t`Payment past due — access until ${date}`
      : line?.kind === "ends"
        ? t`Ends on ${date}`
        : line?.kind === "ended"
          ? t`Ended on ${date}`
          : line?.kind === "renews"
            ? t`Renews on ${date}`
            : null;
  const interval = sub.interval === "month" ? t`Monthly` : sub.interval === "year" ? t`Yearly` : null;
  const note = [interval, when].filter(Boolean).join(" · ");
  const names = formatList(sub.targets.map((x) => x.name)) || t`Subscription`;
  return <SettingsValue label={names} value={status} note={note || undefined} />;
}
