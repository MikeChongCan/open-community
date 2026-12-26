import { Trans, useLingui } from "@lingui/react/macro";

import { Picker, Text as NativeText } from "@expo/ui/swift-ui";
import { pickerStyle, tag, tint } from "@expo/ui/swift-ui/modifiers";
import { closeScreen } from "@/lib/close-screen";
import { Stack } from "expo-router";
import { ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { useColors, useSheetHeader } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { useCompose } from "@/components/compose-hooks";
import { MentionList } from "@/components/mention-list";
import { FormatBar } from "@/components/format-bar";
import { emptyPoll, PollEditor } from "@/components/poll";
import { RichInput } from "@/components/rich-input";
import { FORMAT_BAR_HEIGHT } from "@/components/rich-editor";
import { Button, Chip, Notice } from "@/components/ui";
import { useHostColorScheme } from "@/lib/theme";
import { InlineHost } from "@/components/inline-host";

/**
 * New post on iOS, a native writing page in the page sheet: Cancel and Post as text items in the navigation bar, the space as
 * a system pop-up menu, borderless title and rich-text body on the system background, with the formatting toolbar
 * (bold, lists, link, photo, @, poll) as the keyboard's accessory view. System colors throughout (header and body agree in every appearance).
 */
export function ComposeScreen() {
  const c = useColors();
  const large = useWindowDimensions().fontScale >= 1.6;
  const hostScheme = useHostColorScheme();
  const sheetHeader = useSheetHeader();
  const { t } = useLingui();
  const f = useCompose();
  const s = f.space;
  const requiredLevel = s?.levelLock?.requiredLevel;
  const level = s?.levelLock?.level;
  const line = <View style={{ marginLeft: 16, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />;
  const note = { fontSize: 13, color: c.secondaryLabel } as const;
  return (
    <>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        contentInset={{ bottom: FORMAT_BAR_HEIGHT }}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1, backgroundColor: c.systemBackground }}
        contentContainerStyle={{ paddingBottom: 24 }}
      >
        <View pointerEvents={f.sending ? "none" : "auto"} style={{ opacity: f.sending ? 0.5 : 1 }}>
        {f.choices.length > 0 && (
          <>
            {/* At large text the space goes under its label rather than over it. */}
            <View style={{ minHeight: 44, flexDirection: large ? "column" : "row", alignItems: large ? "flex-start" : "center", gap: large ? 0 : 12, paddingLeft: 16, paddingRight: 8 }}>
              <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.secondaryLabel }}>
                <Trans>Post to</Trans>
              </Text>
              <View style={large ? { alignSelf: "stretch", alignItems: "flex-start" } : { flex: 1, alignItems: "flex-end" }}>
                <InlineHost matchContents colorScheme={hostScheme}>
                  <Picker
                    key={f.moveFailures}
                    label={t`Post to`}
                    selection={f.chosen ?? ""}
                    onSelectionChange={(v) => {
                      haptics.selection();
                      void f.chooseSpace(v as string);
                    }}
                    modifiers={[pickerStyle("menu"), tint(c.label)]}
                  >
                    {f.choices.map((sp) => (
                      <NativeText key={sp.id} modifiers={[tag(sp.id)]}>
                        {`${sp.emoji ? `${sp.emoji} ` : ""}${sp.name}`}
                      </NativeText>
                    ))}
                  </Picker>
                </InlineHost>
              </View>
            </View>
            {line}
          </>
        )}
        {f.unreachable && (
          <View style={{ padding: 16, gap: 8 }}>
            <Notice tone="danger">{f.unreachable.message}</Notice>
            <Button label={t`Try again`} variant="outline" onPress={f.retry} />
          </View>
        )}
        {(f.spaces.isSuccess && f.choices.length === 0) || (s && !s.canPost) ? (
          <View style={{ padding: 16 }}>
            <Notice>
              {f.choices.length === 0
                ? t`You haven't joined any space you can post in. Join one in Spaces first.`
                : s?.levelLock
                  ? t`Posting in this space unlocks at level ${requiredLevel}. You're level ${level} now.`
                  : t`Only admins and moderators can post in this space. Try another space.`}
            </Notice>
          </View>
        ) : null}
        {f.settings?.allowTitles && (
          <>
            <TextInput
              accessibilityLabel={t`Title`}
              placeholder={t`Title (optional)`}
              placeholderTextColor={c.placeholderText}
              maxLength={300}
              value={f.title}
              onChangeText={f.setTitle}
              editable={!f.sending}
              style={{ minHeight: 52, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, fontSize: 22, fontWeight: "700", color: c.label }}
            />
            {line}
          </>
        )}
        {f.moving && (
          <Text accessibilityLiveRegion="polite" dynamicTypeRamp="footnote" style={[note, { paddingHorizontal: 16, paddingTop: 8 }]}>
            <Trans>Moving your pictures…</Trans>
          </Text>
        )}
        {f.editor.ready && <RichInput editor={f.editor} autoFocus={!f.sending} editable={!f.sending} placeholder={t`Write something to share with everyone…`} style={{ minHeight: 180, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12 }} />}
        <View style={{ paddingHorizontal: 16, paddingBottom: f.editor.mentions.active ? 12 : 0 }}>
          <MentionList mentions={f.editor.mentions} />
        </View>
        {f.editor.uploadError && (
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed, paddingHorizontal: 16, paddingBottom: 12 }}>
            {f.editor.uploadError}
          </Text>
        )}
        {f.topics.length > 0 && (
          <View style={{ gap: 8, paddingHorizontal: 16, paddingVertical: 12 }}>
            <Text dynamicTypeRamp="footnote" style={note}>
              {f.settings?.topicRequired ? t`Topics (required), up to 5` : t`Topics, up to 5`}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {f.topics.map((topic) => {
                const on = f.topicIds.includes(topic.id);
                return (
                  <Chip
                    key={topic.id}
                    label={topic.name}
                    selected={on}
                    disabled={!on && f.topicIds.length >= 5}
                    onPress={() => {
                      haptics.selection();
                      f.toggleTopic(topic.id);
                    }}
                  />
                );
              })}
            </View>
          </View>
        )}
        {f.poll && (
          <View style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
            <PollEditor value={f.poll} onChange={f.setPoll} onRemove={() => f.setPoll(null)} />
          </View>
        )}
        {f.error && (
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed, paddingHorizontal: 16 }}>
            {f.error.message}
          </Text>
        )}
        </View>
      </ScrollView>
      <FormatBar editor={f.editor} extra={[{ icon: "chart.bar", label: t`Poll`, on: !!f.poll, disabled: !!f.poll, onPress: () => f.setPoll(emptyPoll()) }]} />
      <Stack.Screen options={{ title: f.sending ? t`Posting…` : t`New post`, ...sheetHeader }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button accessibilityLabel={t`Cancel`} onPress={closeScreen}>
          {t`Cancel`}
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          accessibilityLabel={t({ message: "Post", context: "verb" })}
          disabled={!f.canSubmit}
          tintColor={c.tint}
          style={{ fontWeight: "600" }}
          onPress={() => {
            haptics.light();
            void f.submit();
          }}
        >
          {t({ message: "Post", context: "verb" })}
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
    </>
  );
}
