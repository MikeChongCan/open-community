import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { KeyboardAvoidingView, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { formatClockRange, formatDate, textToDoc, viewerTimeZone } from "@terminus/client";
import { orpc } from "@/lib/api";
import { useColors, useGroupedHeader } from "@/lib/colors";
import { useConfirmDiscard } from "@/lib/discard";
import { haptics } from "@/lib/haptics";
import { defaultEventStart, EventStart } from "@/components/event-start";
import { eventSpaces } from "@/lib/posting";
import { Cell, InsetGroup } from "@/components/inset-grouped";
import { MenuPicker, ScreenToolbar, Segmented } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { Button, Chip, ChipRow, Field, HeaderCancel, Notice } from "@/components/ui";
import { useHeaderHeight } from "expo-router/react-navigation";

const ios = process.env.EXPO_OS === "ios";
const DURATIONS = [30, 60, 90, 120, 180] as const;
/** Called during render, so it follows the active language. */
const durationLabel = (d: number) => {
  if (d < 60) return plural(d, { one: "# minute", other: "# minutes" });
  const hours = d / 60;
  return plural(hours, { one: "# hour", other: "# hours" });
};
const PLACES = {
  online: msg({ message: "Online", context: "event place" }),
  in_person: msg({ message: "In person", context: "event place" }),
  tbd: msg({ message: "TBD", context: "event place" }),
} as const;
type Place = keyof typeof PLACES;

/**
 * New event on the phone, kept simple: space, title, plain description, start (iOS: the system date picker),
 * length, and place, in the member's time zone. Recurrence, capacity, invitations and reminders are set on the web.
 */
export default function NewEvent() {
  const headerHeight = useHeaderHeight();
  const { t } = useLingui();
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
  const leave = useConfirmDiscard(!!title.trim() || !!body.trim(), t`Discard this event?`);
  // The first space the member can post events in is chosen until they pick another (the chips show which).
  const chosen = spaceId ?? spaces[0]?.id;
  const urlOk = !url.trim() || /^https?:\/\/\S+$/.test(url.trim());
  // eslint-disable-next-line react-hooks/purity -- the "already past" check must use the clock at each render (the form re-renders as the member edits); a frozen time would accept a start that has since passed.
  const timeError = !startsAt ? t`Choose a start time` : startsAt.getTime() < Date.now() ? t`The start time has already passed` : null;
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
      timezone: viewerTimeZone(),
      location: { type: place, address: place === "in_person" ? address.trim() || null : null, url: place === "online" ? url.trim() || null : null },
      draft,
      defaultReminder: true,
    });
  };
  const ready = !!chosen && !!title.trim() && !timeError && urlOk && !create.isPending;
  const end = startsAt ? new Date(startsAt.getTime() + minutes * 60_000) : null;
  // "Thu, Mar 5 19:00–20:00 (Asia/Shanghai)": date, weekday and clock from Intl in the app's language.
  const summary = startsAt && end ? `${formatDate(startsAt, { weekday: "short", month: "short", day: "numeric" })} ${formatClockRange(startsAt, end)} (${viewerTimeZone()})` : null;
  const note = t`You can set capacity, repeats, invitations and reminders on the web later. People who sign up get a reminder 24 hours before it starts.`;
  const urlError = t`Links must start with http:// or https://`;
  const meetingLink = t`Meeting link (visible after RSVP)`;

  if (ios) {
    const field = { fontSize: 17, color: c.label, paddingHorizontal: 16 } as const;
    const hairline = <View style={{ marginLeft: 16, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />;
    return (
      <View style={{ flex: 1, backgroundColor: c.systemGroupedBackground }}>
        <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: t`New event`, headerLeft: () => <HeaderCancel /> }} />
        <ScreenToolbar
          items={[
            { label: t`Save as draft`, disabled: !ready, onPress: () => submit(true) },
            { label: t`Publish event`, prominent: true, disabled: !ready, onPress: () => submit(false) },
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
              <Notice tone="danger">{t`You can't create events in any events space yet.`}</Notice>
            </View>
          )}
          {create.error && (
            <View style={{ paddingHorizontal: 16 }}>
              <Notice tone="danger">{create.error.message}</Notice>
            </View>
          )}
          {spaces.length > 1 && (
            <InsetGroup title={t`Space`}>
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
            <TextInput accessibilityLabel={t`Event name`} value={title} onChangeText={setTitle} maxLength={255} placeholder={t`Event name, e.g. Thursday online book club`} placeholderTextColor={c.placeholderText} style={[field, { minHeight: 48 }]} />
            {hairline}
            <TextInput
              accessibilityLabel={t`Details`}
              value={body}
              onChangeText={setBody}
              multiline
              placeholder={t`Details: what you'll talk about, who it's for, what to prepare`}
              placeholderTextColor={c.placeholderText}
              style={[field, { minHeight: 120, paddingTop: 12, paddingBottom: 12, textAlignVertical: "top" }]}
            />
          </InsetGroup>
          <InsetGroup title={t`Time`} footer={summary}>
            <EventStart value={startsAt} onChange={setStartsAt} error={startsAt ? timeError : null} />
            <Cell title={t`Duration`} separator={false} trailing={<MenuPicker options={DURATIONS.map((d) => [String(d), durationLabel(d)] as const)} value={String(minutes)} onChange={(v) => setMinutes(Number(v))} />} />
          </InsetGroup>
          <InsetGroup title={t`Place`} footer={urlOk ? note : urlError}>
            <View style={{ padding: 12 }}>
              <Segmented options={(Object.keys(PLACES) as Place[]).map((p) => [p, t(PLACES[p])] as const)} value={place} onChange={setPlace} />
            </View>
            {place !== "tbd" && hairline}
            {place === "online" && (
              <TextInput accessibilityLabel={t`Meeting link`} value={url} onChangeText={setUrl} autoCapitalize="none" keyboardType="url" placeholder={meetingLink} placeholderTextColor={c.placeholderText} style={[field, { minHeight: 48, color: urlOk ? c.label : c.systemRed }]} />
            )}
            {place === "in_person" && <TextInput accessibilityLabel={t`Address`} value={address} onChangeText={setAddress} placeholder={t`Address`} placeholderTextColor={c.placeholderText} style={[field, { minHeight: 48 }]} />}
          </InsetGroup>
        </ScrollView>
      </View>
    );
  }
  return (
    <View className="flex-1 bg-background">
      <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: t`New event`, headerLeft: () => <HeaderCancel /> }} />
      {/* Edge to edge the window does not resize for the keyboard (and the scroll view's own inset is iOS only). */}
      <KeyboardAvoidingView className="flex-1" behavior="padding" keyboardVerticalOffset={headerHeight}>
        <ScrollView automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive" contentContainerClassName="gap-5 p-4 pb-16" keyboardShouldPersistTaps="handled">
          {spacesQuery.isSuccess && spaces.length === 0 && <Notice tone="danger">{t`You can't create events in any events space yet.`}</Notice>}
          {spaces.length > 1 && (
            <View className="gap-2">
              <Text className="text-sm font-medium text-foreground">{t`Space`}</Text>
              <ChipRow>
                {spaces.map((s) => (
                  <Chip key={s.id} label={`${s.emoji ? `${s.emoji} ` : ""}${s.name}`} selected={chosen === s.id} onPress={() => setSpaceId(s.id)} />
                ))}
              </ChipRow>
            </View>
          )}
          <Field label={t`Event name`} value={title} onChangeText={setTitle} maxLength={255} placeholder={t`For example: Thursday online book club`} />
          <Field label={t`Details`} value={body} onChangeText={setBody} multiline className="min-h-28" placeholder={t`What you'll talk about, who it's for, what to prepare`} />
          <EventStart value={startsAt} onChange={setStartsAt} error={startsAt ? timeError : null} />
          <View className="gap-2">
            <Text className="text-sm font-medium text-foreground">{t`Duration`}</Text>
            <ChipRow>
              {DURATIONS.map((d) => (
                <Chip key={d} label={durationLabel(d)} selected={minutes === d} onPress={() => setMinutes(d)} />
              ))}
            </ChipRow>
          </View>
          {summary && <Text className="text-meta text-muted-foreground">{summary}</Text>}
          <View className="gap-2">
            <Text className="text-sm font-medium text-foreground">{t`Place`}</Text>
            <ChipRow>
              {(Object.keys(PLACES) as Place[]).map((p) => (
                <Chip key={p} label={t(PLACES[p])} selected={place === p} onPress={() => setPlace(p)} />
              ))}
            </ChipRow>
            {place === "online" && <Field value={url} onChangeText={setUrl} autoCapitalize="none" keyboardType="url" placeholder={meetingLink} error={urlOk ? null : urlError} />}
            {place === "in_person" && <Field value={address} onChangeText={setAddress} placeholder={t`Address`} />}
          </View>
          <Text className="text-meta text-muted-foreground">{note}</Text>
          {create.error && <Notice tone="danger">{create.error.message}</Notice>}
          <View className="flex-row flex-wrap justify-end gap-2">
            <Button variant="outline" label={t`Save as draft`} disabled={!ready} onPress={() => submit(true)} />
            <Button label={t`Publish event`} disabled={!ready} onPress={() => submit(false)} />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}
