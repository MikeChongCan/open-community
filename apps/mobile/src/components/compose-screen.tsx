import { Stack } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useMemo, useRef } from "react";
import { KeyboardAvoidingView, ScrollView, Text, TextInput, View } from "react-native";
import { levelUnlockText } from "@terminus/client";
import { serif } from "@/lib/theme";
import { useCompose } from "@/components/compose-hooks";
import { MentionList } from "@/components/mention-list";
import { emptyPoll, PollEditor } from "@/components/poll";
import { FormatBar } from "@/components/format-bar";
import { RichInput } from "@/components/rich-input";
import { Button, Chip, ChipRow, HeaderCancel, Notice } from "@/components/ui";

/**
 * 发帖 on the web and Android: space chips, a serif title, the rich text field with its Material formatting bar above the
 * keyboard (photos go in the text at the cursor), topics and a poll, 发布 in the header.
 * iOS has its own writing page (compose-screen.ios.tsx). Members get no "Agent 起草" (design v0.4); writing help
 * lives in 问知了.
 */
export function ComposeScreen() {
  const f = useCompose();
  const s = f.space;
  const headerHeight = useHeaderHeight();
  const submit = useRef(f.submit);
  submit.current = f.submit;
  // The header changes only with 发布's state, not on every keystroke.
  const options = useMemo(
    () => ({
      headerShown: true,
      title: "发帖",
      headerLeft: () => <HeaderCancel />,
      headerRight: () => <Button small label="发布" className="mr-2" disabled={!f.canSubmit} onPress={() => void submit.current()} />,
    }),
    [f.canSubmit],
  );
  return (
    // Android draws edge to edge (the window does not resize for the keyboard): pad so the bar rides on it.
    <KeyboardAvoidingView className="flex-1 bg-background" behavior="padding" keyboardVerticalOffset={headerHeight}>
      <Stack.Screen options={options} />
      <ScrollView className="flex-1" automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive" contentContainerClassName="gap-4 p-4 pb-8" keyboardShouldPersistTaps="handled">
        <View className="gap-1.5">
          <Text className="text-meta text-muted-foreground">发布到</Text>
          <ChipRow>
            {f.postable.map((sp) => (
              <Chip key={sp.id} label={`${sp.emoji ? `${sp.emoji} ` : ""}${sp.name}`} selected={f.chosen === sp.id} onPress={() => f.chooseSpace(sp.id)} />
            ))}
          </ChipRow>
        </View>
        {f.spaces.isSuccess && f.postable.length === 0 && <Notice>你还没有加入可以发帖的空间。先去「空间」加入一个吧。</Notice>}
        {s && !s.canPost && (
          <Notice>{s.levelLock ? `这个空间${levelUnlockText(s.levelLock.requiredLevel)}发帖，你现在是第 ${s.levelLock.level} 级。` : "这个空间只有管理员和版主可以发帖，换一个空间吧。"}</Notice>
        )}
        {f.settings?.allowTitles && (
          <TextInput
            accessibilityLabel="标题"
            className="text-h2 font-semibold text-foreground"
            style={{ fontFamily: serif }}
            placeholder="标题（可选）"
            placeholderTextColor="#8f8a80"
            maxLength={300}
            value={f.title}
            onChangeText={f.setTitle}
          />
        )}
        <RichInput editor={f.editor} autoFocus placeholder="写点什么，和大家分享…" style={{ minHeight: 160 }} />
        {f.editor.uploadError && <Text className="text-sm text-destructive">{f.editor.uploadError}</Text>}
        {f.topics.length > 0 && (
          <View className="gap-1.5">
            <Text className="text-meta text-muted-foreground">话题{f.settings?.topicRequired ? "（必选）" : ""}，最多 5 个</Text>
            <View className="flex-row flex-wrap gap-2">
              {f.topics.map((t) => {
                const on = f.topicIds.includes(t.id);
                return <Chip key={t.id} label={t.name} selected={on} disabled={!on && f.topicIds.length >= 5} onPress={() => f.toggleTopic(t.id)} />;
              })}
            </View>
          </View>
        )}
        {f.poll && <PollEditor value={f.poll} onChange={f.setPoll} onRemove={() => f.setPoll(null)} />}
        {f.error && <Text className="text-sm text-destructive">{f.error.message}</Text>}
      </ScrollView>
      {/* Pinned above the toolbar: inside the scroll view a bare "@" (the whole list) ran below the keyboard. */}
      <View className="px-4 pb-2"><MentionList mentions={f.editor.mentions} /></View>
      <FormatBar editor={f.editor} extra={[{ icon: "poll", label: "投票", on: !!f.poll, disabled: !!f.poll, onPress: () => f.setPoll(emptyPoll()) }]} />
    </KeyboardAvoidingView>
  );
}
