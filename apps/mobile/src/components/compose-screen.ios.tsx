import { Host } from "@expo/ui";
import { Picker, Text as NativeText } from "@expo/ui/swift-ui";
import { pickerStyle, tag, tint } from "@expo/ui/swift-ui/modifiers";
import { closeScreen } from "@/lib/close-screen";
import { Stack } from "expo-router";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { levelUnlockText } from "@terminus/client";
import { useColors, useSheetHeader } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { useCompose } from "@/components/compose-hooks";
import { MentionList } from "@/components/mention-list";
import { FormatBar } from "@/components/format-bar";
import { emptyPoll, PollEditor } from "@/components/poll";
import { RichInput } from "@/components/rich-input";
import { FORMAT_BAR_HEIGHT } from "@/components/rich-editor";
import { Symbol } from "@/components/symbol";
import { Chip, Notice } from "@/components/ui";
import { useHostColorScheme } from "@/lib/theme";

/**
 * 发帖 on iOS, a native writing page in the page sheet: 取消 and 发布 as text items in the navigation bar, the space as
 * a system pop-up menu, borderless title and rich-text body on the system background, with the formatting toolbar
 * (bold, lists, link, photo, @, poll) as the keyboard's accessory view. System colors throughout (header and body agree in every appearance).
 */
export function ComposeScreen() {
  const c = useColors();
  const hostScheme = useHostColorScheme();
  const sheetHeader = useSheetHeader();
  const f = useCompose();
  const s = f.space;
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
        {f.postable.length > 0 && (
          <>
            <View style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 16, paddingRight: 8 }}>
              <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.secondaryLabel }}>
                发布到
              </Text>
              <View style={{ flex: 1, alignItems: "flex-end" }}>
                <Host matchContents colorScheme={hostScheme}>
                  <Picker
                    label="发布到"
                    selection={f.chosen ?? ""}
                    onSelectionChange={(v) => {
                      haptics.selection();
                      f.chooseSpace(v as string);
                    }}
                    modifiers={[pickerStyle("menu"), tint(c.tint)]}
                  >
                    {f.postable.map((sp) => (
                      <NativeText key={sp.id} modifiers={[tag(sp.id)]}>
                        {`${sp.emoji ? `${sp.emoji} ` : ""}${sp.name}`}
                      </NativeText>
                    ))}
                  </Picker>
                </Host>
              </View>
            </View>
            {line}
          </>
        )}
        {(f.spaces.isSuccess && f.postable.length === 0) || (s && !s.canPost) ? (
          <View style={{ padding: 16 }}>
            <Notice>
              {f.postable.length === 0
                ? "你还没有加入可以发帖的空间。先去「空间」加入一个吧。"
                : s?.levelLock
                  ? `这个空间${levelUnlockText(s.levelLock.requiredLevel)}发帖，你现在是第 ${s.levelLock.level} 级。`
                  : "这个空间只有管理员和版主可以发帖，换一个空间吧。"}
            </Notice>
          </View>
        ) : null}
        {f.settings?.allowTitles && (
          <>
            <TextInput
              accessibilityLabel="标题"
              placeholder="标题（可选）"
              placeholderTextColor={c.placeholderText}
              maxLength={300}
              value={f.title}
              onChangeText={f.setTitle}
              style={{ minHeight: 52, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, fontSize: 22, fontWeight: "700", color: c.label }}
            />
            {line}
          </>
        )}
        <RichInput editor={f.editor} autoFocus placeholder="写点什么，和大家分享…" style={{ minHeight: 180, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12 }} />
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
              话题{f.settings?.topicRequired ? "（必选）" : ""}，最多 5 个
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {f.topics.map((t) => {
                const on = f.topicIds.includes(t.id);
                return (
                  <Chip
                    key={t.id}
                    label={t.name}
                    selected={on}
                    disabled={!on && f.topicIds.length >= 5}
                    onPress={() => {
                      haptics.selection();
                      f.toggleTopic(t.id);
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
        {!f.poll && (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              haptics.selection();
              f.setPoll(emptyPoll());
            }}
            style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, opacity: pressed ? 0.5 : 1 })}
          >
            <Symbol name="chart.bar" size={20} color={c.tint} />
            <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.tint }}>
              添加投票
            </Text>
          </Pressable>
        )}
        {f.error && (
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed, paddingHorizontal: 16 }}>
            {f.error.message}
          </Text>
        )}
      </ScrollView>
      <FormatBar editor={f.editor} extra={[{ icon: "chart.bar", label: "投票", on: !!f.poll, disabled: !!f.poll, onPress: () => f.setPoll(emptyPoll()) }]} />
      <Stack.Screen options={{ title: "发帖", ...sheetHeader }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button accessibilityLabel="取消" onPress={closeScreen}>
          取消
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          accessibilityLabel="发布"
          disabled={!f.canSubmit}
          tintColor={c.tint}
          style={{ fontWeight: "600" }}
          onPress={() => {
            haptics.light();
            void f.submit();
          }}
        >
          发布
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
    </>
  );
}
