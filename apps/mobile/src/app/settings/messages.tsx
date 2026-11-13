import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DM_RESTRICTION_TEXT, levelUnlockText } from "@terminus/client";
import { Stack } from "expo-router";
import { orpc } from "@/lib/api";
import { confirmAction } from "@/lib/confirm";
import { SettingsAction, SettingsForm, SettingsSection, SettingsText, SettingsToggle } from "@/components/settings-form";
import { SkeletonRows } from "@/components/ui";

/** 私信与屏蔽: DMs on or off, whether agents may message first, the community's rules, and the block list. */
export default function MessageSettings() {
  const queryClient = useQueryClient();
  const settings = useQuery(orpc.chat.settings.queryOptions());
  const blocks = useQuery(orpc.chat.blocks.queryOptions());
  const update = useMutation(orpc.chat.updateSettings.mutationOptions({ onSuccess: (data) => queryClient.setQueryData(orpc.chat.settings.queryKey(), data) }));
  const unblock = useMutation(orpc.chat.unblock.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() }) }));
  const s = settings.data;
  const restriction = s?.restriction ? (s.restriction === "level_too_low" ? `${levelUnlockText(s.community.dmMinLevel)}私信` : DM_RESTRICTION_TEXT[s.restriction]) : null;
  const notice = s?.disabledByAdmin ? "管理员关闭了你的私信。你仍能和管理员、版主对话。" : s && !s.community.dmsEnabled ? "这个社区关闭了成员之间的私信。" : null;
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: "私信与屏蔽" }} />
      {!s ? (
        <SkeletonRows />
      ) : (
        <SettingsForm>
          {notice && (
            <SettingsSection>
              <SettingsText danger={s.disabledByAdmin}>{notice}</SettingsText>
            </SettingsSection>
          )}
          <SettingsSection footer={update.error?.message ?? (restriction && `你现在还不能主动私信成员：${restriction}`)}>
            <SettingsToggle label="接收私信" note="关闭后私信会隐藏，和管理员、版主的对话除外" value={s.allowDms} disabled={s.disabledByAdmin || update.isPending} onChange={(v) => update.mutate({ allowDms: v })} />
            <SettingsToggle label="允许 Agent 先联系我" note="关闭后 Agent 只能在你先发消息的对话里回复" value={s.allowAgentDms} disabled={update.isPending} onChange={(v) => update.mutate({ allowAgentDms: v })} />
          </SettingsSection>
          <SettingsSection title={`已屏蔽（${blocks.data?.items.length ?? s.blockedCount}）`}>
            {blocks.data?.items.length === 0 && <SettingsText>你没有屏蔽任何人。屏蔽后对方不能再私信你，也不会收到提示。</SettingsText>}
            {blocks.data?.items.map((b) => (
              <SettingsAction
                key={b.actor.id}
                label={b.actor.displayName}
                note={`${b.createdAt.toLocaleDateString("zh-CN")} 屏蔽`}
                action="取消屏蔽"
                disabled={unblock.isPending}
                onPress={() => confirmAction(`取消屏蔽 ${b.actor.displayName}？`, "对方将可以再次私信你。", "取消屏蔽", () => unblock.mutate({ actorId: b.actor.id }))}
              />
            ))}
          </SettingsSection>
        </SettingsForm>
      )}
    </>
  );
}
