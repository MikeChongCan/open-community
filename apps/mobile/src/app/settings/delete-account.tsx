import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatList } from "@terminus/client";
import { Stack } from "expo-router";
import { useState } from "react";
import { orpc } from "@/lib/api";
import { confirmAction } from "@/lib/confirm";
import { endSession } from "@/lib/sign-out";
import { SettingsForm, SettingsRow, SettingsSection, SettingsText, SettingsTextField } from "@/components/settings-form";
import { Button, SkeletonRows } from "@/components/ui";

/**
 * Delete account (App Store 5.1.1(v)): what goes and what stays, the communities that need another admin first, and
 * the sign-in email typed again to confirm. On success every session is gone on the server; this device forgets it too.
 */
export default function DeleteAccount() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const check = useQuery(orpc.me.accountDeletion.queryOptions());
  const [typed, setTyped] = useState("");
  const remove = useMutation(orpc.me.deleteAccount.mutationOptions({ onSuccess: () => endSession(queryClient) }));
  const c = check.data;
  const blocked = !!c?.soleAdminOf.length;
  const matches = !!c && typed.trim().toLowerCase() === c.email.toLowerCase();
  const communities = formatList(c?.soleAdminOf.map((x) => x.name) ?? []);
  const confirm = () =>
    confirmAction(t`Delete your account?`, t`This can't be undone.`, t`Delete account`, () => remove.mutate({ confirmEmail: typed.trim() }));
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: t`Delete account` }} />
      {check.error ? (
        <SettingsForm>
          <SettingsSection>
            <SettingsText danger>{check.error.message}</SettingsText>
          </SettingsSection>
        </SettingsForm>
      ) : !c ? (
        <SkeletonRows of={check} />
      ) : (
        <SettingsForm>
          <SettingsSection title={t`What is deleted`}>
            <SettingsText>{t`You are signed out on every device. Your sign-in methods, profile, devices and preferences in every community are removed. This can't be undone.`}</SettingsText>
          </SettingsSection>
          <SettingsSection title={t`What stays`}>
            <SettingsText>{t`Your posts, comments and messages stay, shown as from a deleted member. Orders are kept as the law requires, without your email.`}</SettingsText>
          </SettingsSection>
          <SettingsSection title={t`Subscriptions`}>
            <SettingsText danger>{t`Deleting your account cancels your paid subscriptions at once. The period already paid is not refunded.`}</SettingsText>
          </SettingsSection>
          {blocked && (
            <SettingsSection title={t`You are the only admin`}>
              <SettingsText danger>{t`Make someone else an admin of ${communities} before you delete your account.`}</SettingsText>
            </SettingsSection>
          )}
          <SettingsSection footer={remove.error?.message ?? null}>
            <SettingsTextField
              label={t`Type your sign-in email to confirm`}
              value={typed}
              onChange={setTyped}
              keyboardType="email-address"
              autoCapitalize="none"
              placeholder={c.email}
            />
            <SettingsRow>
              <Button variant="destructive" label={t`Delete account`} disabled={blocked || !matches || remove.isPending} onPress={confirm} />
            </SettingsRow>
          </SettingsSection>
        </SettingsForm>
      )}
    </>
  );
}
