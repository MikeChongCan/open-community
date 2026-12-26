import { Trans, useLingui } from "@lingui/react/macro";
import { Stack } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useLayoutEffect, useMemo, useRef } from "react";
import { KeyboardAvoidingView, ScrollView, Text, TextInput, View } from "react-native";
import { useColors } from "@/lib/colors";
import { useCompose } from "@/components/compose-hooks";
import { MentionList } from "@/components/mention-list";
import { emptyPoll, PollEditor } from "@/components/poll";
import { FormatBar } from "@/components/format-bar";
import { RichInput } from "@/components/rich-input";
import { Button, Chip, HeaderCancel, Notice } from "@/components/ui";
import { MoreMenu } from "@/components/more-menu";
import { Symbol } from "@/components/symbol";

/**
 * New post on the web and Android: a "Post in" menu, a title, the rich text field with its Material formatting bar above the
 * keyboard (photos go in the text at the cursor), topics and a poll, Post in the header.
 * iOS has its own writing page (compose-screen.ios.tsx). Members get no "Agent draft" (design v0.4); writing help
 * lives in the assistant.
 */
export function ComposeScreen() {
  const { t } = useLingui();
  const f = useCompose();
  const s = f.space;
  const requiredLevel = s?.levelLock?.requiredLevel;
  const level = s?.levelLock?.level;
  const headerHeight = useHeaderHeight();
  const c = useColors();
  const spaceLabel = (sp: { name: string; emoji: string | null }) => `${sp.emoji ? `${sp.emoji} ` : ""}${sp.name}`;
  const chosen = f.choices.find((sp) => sp.id === f.chosen);
  const current = chosen ? spaceLabel(chosen) : "";
  const submit = useRef(f.submit);
  useLayoutEffect(() => {
    submit.current = f.submit;
  });
  // The header changes only with Post's state, not on every keystroke.
  const options = useMemo(
    () => ({
      headerShown: true,
      title: f.sending ? t`Posting…` : t`New post`,
      headerLeft: () => <HeaderCancel />,
      headerRight: () => <Button small label={t({ message: "Post", context: "verb" })} className="mr-2" disabled={!f.canSubmit} onPress={() => void submit.current()} />,
    }),
    [f.canSubmit, f.sending, t],
  );
  return (
    // Android draws edge to edge (the window does not resize for the keyboard): pad so the bar rides on it.
    <KeyboardAvoidingView className="flex-1 bg-background" behavior="padding" keyboardVerticalOffset={headerHeight}>
      <Stack.Screen options={options} />
      <ScrollView className="flex-1" automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive" contentContainerClassName="p-4 pb-8" keyboardShouldPersistTaps="handled">
        <View className="gap-4" pointerEvents={f.sending ? "none" : "auto"} style={{ opacity: f.sending ? 0.5 : 1 }}>
        {f.choices.length > 0 && (
          <MoreMenu
            fit
            label={t`Post in: ${current}`}
            actions={f.choices.map((sp) => ({ label: spaceLabel(sp), selected: f.chosen === sp.id, onPress: () => void f.chooseSpace(sp.id) }))}
            trigger={
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Text className="text-body text-muted-foreground">{t`Post in: ${current}`}</Text>
                <Symbol name="chevron.down" size={16} color={c.secondaryLabel} />
              </View>
            }
          />
        )}
        {f.moving && <Text className="text-sm text-muted-foreground" accessibilityLiveRegion="polite"><Trans>Moving your pictures…</Trans></Text>}
        {f.spaces.isSuccess && f.choices.length === 0 && <Notice>{t`You haven't joined any space you can post in. Join one in Spaces first.`}</Notice>}
        {s && !s.canPost && (
          <Notice>{s.levelLock ? t`Posting in this space unlocks at level ${requiredLevel}. You're level ${level} now.` : t`Only admins and moderators can post in this space. Try another space.`}</Notice>
        )}
        {f.settings?.allowTitles && (
          <TextInput
            accessibilityLabel={t`Title`}
            className="text-h2 font-semibold text-foreground"
            placeholder={t`Title (optional)`}
            placeholderTextColor={c.secondaryLabel}
            maxLength={300}
            value={f.title}
            onChangeText={f.setTitle}
            editable={!f.sending}
          />
        )}
        {f.editor.ready && <RichInput editor={f.editor} autoFocus={!f.sending} editable={!f.sending} placeholder={t`Write something to share with everyone…`} style={{ minHeight: 160 }} />}
        {f.editor.uploadError && <Text className="text-sm text-destructive">{f.editor.uploadError}</Text>}
        {f.topics.length > 0 && (
          <View className="gap-1.5">
            <Text className="text-meta text-muted-foreground">{f.settings?.topicRequired ? t`Topics (required), up to 5` : t`Topics, up to 5`}</Text>
            <View className="flex-row flex-wrap gap-2">
              {f.topics.map((topic) => {
                const on = f.topicIds.includes(topic.id);
                return <Chip key={topic.id} label={topic.name} selected={on} disabled={!on && f.topicIds.length >= 5} onPress={() => f.toggleTopic(topic.id)} />;
              })}
            </View>
          </View>
        )}
        {f.poll && <PollEditor value={f.poll} onChange={f.setPoll} onRemove={() => f.setPoll(null)} />}
        {f.error && <Text className="text-sm text-destructive">{f.error.message}</Text>}
        {f.unreachable && (
          <View className="items-start gap-2">
            <Text className="text-sm text-destructive">{f.unreachable.message}</Text>
            <Button label={t`Try again`} variant="outline" onPress={f.retry} />
          </View>
        )}
        </View>
      </ScrollView>
      {/* Pinned above the toolbar: inside the scroll view a bare "@" (the whole list) ran below the keyboard. */}
      <View className="px-4 pb-2"><MentionList mentions={f.editor.mentions} /></View>
      {!f.sending && <FormatBar editor={f.editor} extra={[{ icon: "poll", label: t`Poll`, on: !!f.poll, disabled: !!f.poll, onPress: () => f.setPoll(emptyPoll()) }]} />}
    </KeyboardAvoidingView>
  );
}
