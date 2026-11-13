import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { useEffect, useSyncExternalStore } from "react";
import { orpc } from "@/lib/api";
import { confirmAction, notice } from "@/lib/confirm";
import { haptics } from "@/lib/haptics";
import { zonePick } from "@/lib/zone-pick";
import { SettingsForm, SettingsLink, SettingsSection, SettingsText, SettingsValue } from "@/components/settings-form";
import { SkeletonRows } from "@/components/ui";

/**
 * 社区设置 (admins): the community's time zone, which event pages show beside each member's own, and the imported
 * members still hidden from the directory because the import did not say whether the source platform listed them.
 */
export default function CommunityAdmin() {
  const queryClient = useQueryClient();
  const settings = useQuery(orpc.community.settings.queryOptions());
  const hidden = useQuery(orpc.members.importedHidden.queryOptions());
  const save = useMutation(
    orpc.community.updateSettings.mutationOptions({
      onSuccess: () => {
        haptics.success();
        return queryClient.invalidateQueries({ queryKey: orpc.community.key() }).then(() => queryClient.invalidateQueries({ queryKey: orpc.me.key() }));
      },
      onError: (e) => notice(e.message),
    }),
  );
  const reveal = useMutation(
    orpc.members.revealImported.mutationOptions({
      onSuccess: ({ revealed }) => {
        haptics.success();
        void queryClient.invalidateQueries();
        notice(`已公开 ${revealed} 位导入成员`);
      },
      onError: (e) => notice(e.message),
    }),
  );
  // The 选择时区 screen hands its choice back through zonePick.
  const picked = useSyncExternalStore(zonePick.subscribe, zonePick.get);
  useEffect(() => {
    if (!picked) return;
    zonePick.set(null);
    save.mutate({ timezone: picked });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked]);
  const zone = settings.data?.timezone ?? null;
  const count = hidden.data?.count ?? 0;
  const confirmReveal = () =>
    confirmAction(
      "全部公开这些导入成员？",
      `${count} 位还没认领账号的导入成员会出现在成员目录里，并标注「未认领」。明确设为隐藏的成员不受影响；他们认领账号后可以自己决定。此操作会记入审计日志。`,
      "全部公开",
      () => reveal.mutate({}),
      "取消",
      false,
    );
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: "社区设置" }} />
      {!settings.data ? (
        <SkeletonRows />
      ) : (
        <SettingsForm>
          <SettingsSection title="时区" footer="活动页会在成员自己的时区旁边显示社区时间。">
            <SettingsLink
              label="社区时区"
              icon="globe"
              iconColor="blue"
              value={zone ?? "未设置"}
              onPress={() => router.push({ pathname: "/settings/timezone", params: zone ? { zone } : {} })}
            />
            {zone && <SettingsLink label="清除社区时区" danger onPress={() => save.mutate({ timezone: null })} />}
          </SettingsSection>
          <SettingsSection title="导入的成员" footer="导入的成员，如果导入时没有说明他们是否列在成员目录里，会先隐藏。公开后他们仍标注「未认领」，认领账号后可以自己决定。">
            {hidden.data ? (
              count > 0 ? (
                <>
                  <SettingsValue label="因可见性未知而隐藏" value={`${count} 位`} />
                  <SettingsLink label="全部公开" icon="eye" iconColor="blue" onPress={reveal.isPending ? undefined : confirmReveal} />
                </>
              ) : (
                <SettingsText>没有因可见性未知而隐藏的导入成员。</SettingsText>
              )
            ) : (
              <SettingsText>{hidden.error ? hidden.error.message : "正在读取…"}</SettingsText>
            )}
          </SettingsSection>
        </SettingsForm>
      )}
    </>
  );
}
