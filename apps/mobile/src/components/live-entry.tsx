import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { Linking, Platform, Text, View } from "react-native";
import { orpc, webUrl } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { confirmAction, notice } from "@/lib/confirm";
import { eventWhen, viewerZone } from "@/lib/event-time";
import { Cell, InsetGroup } from "@/components/inset-grouped";
import { Symbol } from "@/components/symbol";
import { Button } from "@/components/ui";

/** Native rooms join in the app; the web build opens the existing web room. */
async function openLiveRoom(eventId: string, communityId: string | undefined) {
  const next = `/events/${eventId}/live?enter=true${communityId ? `&community=${communityId}` : ""}`;
  if (Platform.OS === "web") return Linking.openURL(`${webUrl}${next}`);
  router.push({ pathname: "/live/[eventId]", params: { eventId } });
}

export function LiveEntry({ eventId, grouped, title, startsAt, endsAt }: { eventId: string; grouped: boolean; /** Names the event (and says when it is) when several are listed together. */ title?: string; startsAt?: Date; endsAt?: Date }) {
  const c = useColors();
  const queryClient = useQueryClient();
  const key = orpc.live.get.queryKey({ input: { eventId } });
  const live = useQuery({ ...orpc.live.get.queryOptions({ input: { eventId } }), refetchInterval: 30_000 });
  const me = useQuery(orpc.me.get.queryOptions());
  const open = async () => {
    await openLiveRoom(eventId, me.data?.communityId);
    await queryClient.invalidateQueries({ queryKey: key });
  };
  const start = useMutation(orpc.live.start.mutationOptions({ onSuccess: (room) => (queryClient.setQueryData(key, room), open()), onError: (e) => notice(e.message) }));
  const end = useMutation(orpc.live.end.mutationOptions({ onSuccess: (room) => queryClient.setQueryData(key, room), onError: (e) => notice(e.message) }));
  const confirmEnd = () => confirmAction("结束这场直播？", "所有人都会被请出直播间。", "结束直播", () => end.mutate({ eventId }));
  const room = live.data;
  if (!room || (room.state !== "live" && !room.canHost)) return null;
  const isLive = room.state === "live";
  const when = startsAt && endsAt ? eventWhen(startsAt, endsAt, viewerZone(me.data)) : null;
  const status = isLive ? `直播中 · ${room.participants.length}/${room.maxParticipants} 人` : `小型视频直播，最多 ${room.maxParticipants} 人`;

  if (grouped) {
    return (
      <InsetGroup title={title ? undefined : "直播"}>
        <Cell
          leading={<Symbol name="dot.radiowaves.left.and.right" size={20} color={isLive ? c.systemRed : c.tint} />}
          inset={56}
          title={title ?? (isLive ? "加入直播" : "开始直播")}
          trailing={title ? <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: isLive ? c.systemRed : c.tint }}>{isLive ? "加入" : "开始"}</Text> : undefined}
          subtitle={title ? [when, status].filter(Boolean).join("\n") : status}
          chevron
          separator={isLive && room.canHost}
          onPress={() => (isLive ? void open() : start.mutate({ eventId }))}
        />
        {isLive && room.canHost && <Cell leading={<Symbol name="stop.circle" size={20} color={c.systemRed} />} inset={56} title="结束直播" separator={false} onPress={confirmEnd} />}
      </InsetGroup>
    );
  }
  return (
    <View className="flex-row flex-wrap items-center gap-2 rounded-2xl border border-border p-3">
      {title && <Text numberOfLines={1} className="w-full text-body font-semibold text-foreground">{title}</Text>}
      {title && !!when && <Text className="w-full text-sm text-muted-foreground">{when}</Text>}
      <Text className={`flex-1 text-sm ${isLive ? "font-medium text-destructive" : "text-muted-foreground"}`}>{status}</Text>
      {isLive && room.canHost && <Button variant="outline" small label="结束直播" onPress={confirmEnd} />}
      <Button small icon="dot.radiowaves.left.and.right" label={isLive ? "加入直播" : "开始直播"} disabled={start.isPending} onPress={() => (isLive ? void open() : start.mutate({ eventId }))} />
    </View>
  );
}
