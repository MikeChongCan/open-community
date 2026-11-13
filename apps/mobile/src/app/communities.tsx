import { useQuery } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { useState } from "react";
import { orpc } from "@/lib/api";
import { COMMUNITY_ROLE_LABELS, useJoinCommunity, useSwitchCommunity } from "@/lib/communities";
import { SettingsAction, SettingsForm, SettingsLink, SettingsSection, SettingsText, SettingsTextField } from "@/components/settings-form";

export default function Communities() {
  const mine = useQuery(orpc.me.communities.queryOptions());
  const switching = useSwitchCommunity();
  const join = useJoinCommunity();
  const [text, setText] = useState("");
  const busy = switching.isPending || join.isPending;
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: switching.isPending ? "正在切换…" : "切换社区" }} />
      <SettingsForm>
        <SettingsSection title="我的社区">
          {(mine.data?.items ?? []).map((c) => {
            const active = c.id === mine.data?.activeCommunityId;
            const role = c.status === "pending" ? "等待审批" : COMMUNITY_ROLE_LABELS[c.role];
            return (
              <SettingsLink
                key={c.id}
                label={c.name}
                value={active ? `当前 · ${role}` : role}
                dot={c.hasUnread && !active}
                onPress={busy || active ? undefined : () => switching.mutate(c.id)}
              />
            );
          })}
          {switching.error && <SettingsText danger>{switching.error.message}</SettingsText>}
        </SettingsSection>
        <SettingsSection title="加入社区" footer="输入邀请码或邀请链接，也可以输入社区的链接或标识。">
          <SettingsTextField label="邀请码或社区链接" value={text} onChange={setText} autoCapitalize="none" keyboardType="url" placeholder="邀请码或链接" />
          <SettingsAction label={join.isPending ? "正在加入…" : "加入这个社区"} action="加入" disabled={busy || !text.trim()} onPress={() => join.mutate(text)} />
          {join.error && <SettingsText danger>{join.error.message}</SettingsText>}
        </SettingsSection>
      </SettingsForm>
    </>
  );
}
