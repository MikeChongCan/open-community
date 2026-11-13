import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { textToDoc } from "@terminus/client";
import { orpc } from "@/lib/api";
import { useColors, useGroupedHeader } from "@/lib/colors";
import { useConfirmDiscard } from "@/lib/discard";
import { haptics } from "@/lib/haptics";
import { defaultEventStart, EventStart } from "@/components/event-start";
import { eventSpaces, pad, WEEKDAYS } from "@/components/events";
import { Cell, InsetGroup } from "@/components/inset-grouped";
import { MenuPicker, ScreenToolbar, Segmented } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { Button, Chip, ChipRow, Field, HeaderCancel, Notice } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";
const DURATIONS = [30, 60, 90, 120, 180] as const;
const durationLabel = (d: number) => (d < 60 ? `${d} 分钟` : `${d / 60} 小时`);
const PLACES = { online: "线上", in_person: "线下", tbd: "待定" } as const;
type Place = keyof typeof PLACES;

const deviceTimezone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
  } catch {
    return "Asia/Shanghai";
  }
};

/**
 * 新建活动 on the phone, kept simple: space, title, plain description, start (iOS: the system date picker),
 * length, and place, in the device's time zone. Recurrence, capacity, invitations and reminders are set on the web.
 */
export default function NewEvent() {
  const c = useColors();
  const groupedHeader = useGroupedHeader();
  const params = useLocalSearchParams<{ spaceId?: string }>();
  const queryClient = useQueryClient();
  const me = useQuery(orpc.me.get.queryOptions());
  const spacesQuery = useQuery(orpc.spaces.list.queryOptions());
  const spaces = eventSpaces(spacesQuery.data?.spaces, me.data);
  const [spaceId, setSpaceId] = useState<string | undefined>(params.spaceId);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [startsAt, setStartsAt] = useState<Date | null>(defaultEventStart);
  const [minutes, setMinutes] = useState<number>(60);
  const [place, setPlace] = useState<Place>("online");
  const [address, setAddress] = useState("");
  const [url, setUrl] = useState("");
  const leave = useConfirmDiscard(!!title.trim() || !!body.trim(), "放弃这个活动？");
  // The first space the member can post events in is chosen until they pick another (the chips show which).
  const chosen = spaceId ?? spaces[0]?.id;
  const urlOk = !url.trim() || /^https?:\/\/\S+$/.test(url.trim());
  const timeError = !startsAt ? "请选择开始时间" : startsAt.getTime() < Date.now() ? "开始时间已经过去了" : null;
  const create = useMutation(
    orpc.events.create.mutationOptions({
      onSuccess: async (e) => {
        await queryClient.invalidateQueries({ queryKey: orpc.events.key() });
        leave(() => router.replace({ pathname: "/events/[eventId]", params: { eventId: e.id } }));
      },
    }),
  );
  const submit = (draft: boolean) => {
    if (!chosen || !startsAt) return;
    create.mutate({
      spaceId: chosen,
      title: title.trim(),
      body: textToDoc(body.trim()),
      startsAt: startsAt.toISOString(),
      endsAt: new Date(startsAt.getTime() + minutes * 60_000).toISOString(),
      timezone: deviceTimezone(),
      location: { type: place, address: place === "in_person" ? address.trim() || null : null, url: place === "online" ? url.trim() || null : null },
      draft,
      defaultReminder: true,
    });
  };
  const ready = !!chosen && !!title.trim() && !timeError && urlOk && !create.isPending;
  const end = startsAt ? new Date(startsAt.getTime() + minutes * 60_000) : null;
  const summary = startsAt && end ? `${startsAt.getMonth() + 1}月${startsAt.getDate()}日 ${WEEKDAYS[startsAt.getDay()]} ${pad(startsAt.getHours())}:${pad(startsAt.getMinutes())}–${pad(end.getHours())}:${pad(end.getMinutes())}（${deviceTimezone()}）` : null;
  const note = "名额、重复、邀请和提醒可以之后在网页版设置。报名的人会在开始前 24 小时收到提醒。";

  if (ios) {
    const field = { fontSize: 17, color: c.label, paddingHorizontal: 16 } as const;
    const hairline = <View style={{ marginLeft: 16, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />;
    return (
      <View style={{ flex: 1, backgroundColor: c.systemGroupedBackground }}>
        <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: "新建活动", headerLeft: () => <HeaderCancel /> }} />
        <ScreenToolbar
          items={[
            { label: "存为草稿", disabled: !ready, onPress: () => submit(true) },
            { label: "发布活动", prominent: true, disabled: !ready, onPress: () => submit(false) },
          ]}
        />
        <ScrollView
          automaticallyAdjustKeyboardInsets
          contentInsetAdjustmentBehavior="automatic"
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ gap: 28, paddingTop: 16, paddingBottom: 48 }}
        >
          {spacesQuery.isSuccess && spaces.length === 0 && (
            <View style={{ paddingHorizontal: 16 }}>
              <Notice tone="danger">你还不能在任何活动空间创建活动。</Notice>
            </View>
          )}
          {create.error && (
            <View style={{ paddingHorizontal: 16 }}>
              <Notice tone="danger">{create.error.message}</Notice>
            </View>
          )}
          {spaces.length > 1 && (
            <InsetGroup title="空间">
              {spaces.map((s, i) => (
                <Cell
                  key={s.id}
                  title={`${s.emoji ? `${s.emoji} ` : ""}${s.name}`}
                  trailing={chosen === s.id ? <Symbol name="checkmark" size={16} weight="semibold" color={c.tint} /> : null}
                  separator={i < spaces.length - 1}
                  onPress={() => {
                    haptics.selection();
                    setSpaceId(s.id);
                  }}
                />
              ))}
            </InsetGroup>
          )}
          <InsetGroup>
            <TextInput accessibilityLabel="活动名称" value={title} onChangeText={setTitle} maxLength={255} placeholder="活动名称，例如：周四线上读书会" placeholderTextColor={c.placeholderText} style={[field, { minHeight: 48 }]} />
            {hairline}
            <TextInput
              accessibilityLabel="介绍"
              value={body}
              onChangeText={setBody}
              multiline
              placeholder="介绍：这次聊什么、适合谁、需要准备什么"
              placeholderTextColor={c.placeholderText}
              style={[field, { minHeight: 120, paddingTop: 12, paddingBottom: 12, textAlignVertical: "top" }]}
            />
          </InsetGroup>
          <InsetGroup title="时间" footer={summary}>
            <EventStart value={startsAt} onChange={setStartsAt} error={startsAt ? timeError : null} />
            <Cell title="时长" separator={false} trailing={<MenuPicker options={DURATIONS.map((d) => [String(d), durationLabel(d)] as const)} value={String(minutes)} onChange={(v) => setMinutes(Number(v))} />} />
          </InsetGroup>
          <InsetGroup title="地点" footer={urlOk ? note : "链接要以 http:// 或 https:// 开头"}>
            <View style={{ padding: 12 }}>
              <Segmented options={Object.entries(PLACES) as [Place, string][]} value={place} onChange={setPlace} />
            </View>
            {place !== "tbd" && hairline}
            {place === "online" && (
              <TextInput accessibilityLabel="会议链接" value={url} onChangeText={setUrl} autoCapitalize="none" keyboardType="url" placeholder="会议链接（报名后可见）" placeholderTextColor={c.placeholderText} style={[field, { minHeight: 48, color: urlOk ? c.label : c.systemRed }]} />
            )}
            {place === "in_person" && <TextInput accessibilityLabel="地址" value={address} onChangeText={setAddress} placeholder="地址" placeholderTextColor={c.placeholderText} style={[field, { minHeight: 48 }]} />}
          </InsetGroup>
        </ScrollView>
      </View>
    );
  }
  return (
    <View className="flex-1 bg-background">
      <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: "新建活动", headerLeft: () => <HeaderCancel /> }} />
      <ScrollView automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive" contentContainerClassName="gap-5 p-4 pb-16" keyboardShouldPersistTaps="handled">
        {spacesQuery.isSuccess && spaces.length === 0 && <Notice tone="danger">你还不能在任何活动空间创建活动。</Notice>}
        {spaces.length > 1 && (
          <View className="gap-2">
            <Text className="text-sm font-medium text-foreground">空间</Text>
            <ChipRow>
              {spaces.map((s) => (
                <Chip key={s.id} label={`${s.emoji ? `${s.emoji} ` : ""}${s.name}`} selected={chosen === s.id} onPress={() => setSpaceId(s.id)} />
              ))}
            </ChipRow>
          </View>
        )}
        <Field label="活动名称" value={title} onChangeText={setTitle} maxLength={255} placeholder="例如：周四线上读书会" />
        <Field label="介绍" value={body} onChangeText={setBody} multiline className="min-h-28" placeholder="这次聊什么、适合谁、需要准备什么" />
        <EventStart value={startsAt} onChange={setStartsAt} error={startsAt ? timeError : null} />
        <View className="gap-2">
          <Text className="text-sm font-medium text-foreground">时长</Text>
          <ChipRow>
            {DURATIONS.map((d) => (
              <Chip key={d} label={durationLabel(d)} selected={minutes === d} onPress={() => setMinutes(d)} />
            ))}
          </ChipRow>
        </View>
        {summary && <Text className="text-meta text-muted-foreground">{summary}</Text>}
        <View className="gap-2">
          <Text className="text-sm font-medium text-foreground">地点</Text>
          <ChipRow>
            {(Object.keys(PLACES) as Place[]).map((p) => (
              <Chip key={p} label={PLACES[p]} selected={place === p} onPress={() => setPlace(p)} />
            ))}
          </ChipRow>
          {place === "online" && <Field value={url} onChangeText={setUrl} autoCapitalize="none" keyboardType="url" placeholder="会议链接（报名后可见）" error={urlOk ? null : "链接要以 http:// 或 https:// 开头"} />}
          {place === "in_person" && <Field value={address} onChangeText={setAddress} placeholder="地址" />}
        </View>
        <Text className="text-meta text-muted-foreground">{note}</Text>
        {create.error && <Notice tone="danger">{create.error.message}</Notice>}
        <View className="flex-row justify-end gap-2">
          <Button variant="outline" label="存为草稿" disabled={!ready} onPress={() => submit(true)} />
          <Button label="发布活动" disabled={!ready} onPress={() => submit(false)} />
        </View>
      </ScrollView>
    </View>
  );
}
