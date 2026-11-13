import { Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { Segmented } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";

/** A poll being written: question, 2–5 options, a deadline in days from now (or none), whether members see results. */
export type PollDraft = { question: string; options: string[]; days: number | null; membersSeeResults: boolean };
export const emptyPoll = (): PollDraft => ({ question: "", options: ["", ""], days: null, membersSeeResults: true });

/** The draft as the API takes it, or null while incomplete. */
export function pollInput(d: PollDraft) {
  const options = d.options.map((o) => o.trim()).filter(Boolean);
  if (!d.question.trim() || options.length < 2) return null;
  return { question: d.question.trim(), options, closesAt: d.days ? new Date(Date.now() + d.days * 86_400_000).toISOString() : null, membersSeeResults: d.membersSeeResults };
}

const DEADLINES: [string, number | null, string][] = [
  ["none", null, "不截止"],
  ["1", 1, "1 天"],
  ["3", 3, "3 天"],
  ["7", 7, "7 天"],
];

/**
 * The composer's poll on iOS: one inset group with hairlines (question, options, 添加选项), the deadline as a
 * segmented control and 成员可见结果 as a system switch. No outlined fields.
 */
export function PollEditor({ value, onChange, onRemove }: { value: PollDraft; onChange: (d: PollDraft) => void; onRemove: () => void }) {
  const c = useColors();
  const set = (patch: Partial<PollDraft>) => onChange({ ...value, ...patch });
  const line = <View style={{ marginLeft: 16, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />;
  const field = { flex: 1, minHeight: 44, fontSize: 17, color: c.label } as const;
  const deadline = DEADLINES.find(([, days]) => days === value.days)?.[0] ?? "none";
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 4 }}>
        <Symbol name="chart.bar" size={15} color={c.secondaryLabel} />
        <Text dynamicTypeRamp="footnote" style={{ flex: 1, marginLeft: 6, fontSize: 13, color: c.secondaryLabel }}>
          投票
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel="移除投票" hitSlop={10} onPress={onRemove}>
          <Symbol name="xmark.circle.fill" size={20} color={c.tertiaryLabel} />
        </Pressable>
      </View>
      <View style={{ borderRadius: 12, borderCurve: "continuous", overflow: "hidden", backgroundColor: c.secondarySystemBackground }}>
        <View style={{ paddingHorizontal: 16 }}>
          <TextInput
            accessibilityLabel="投票问题"
            style={[field, { fontWeight: "600" }]}
            placeholder="投票问题"
            placeholderTextColor={c.placeholderText}
            maxLength={300}
            value={value.question}
            onChangeText={(question) => set({ question })}
          />
        </View>
        {value.options.map((o, i) => (
          <View key={i}>
            {line}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 16, paddingRight: 12 }}>
              <TextInput
                accessibilityLabel={`选项 ${i + 1}`}
                style={field}
                placeholder={`选项 ${i + 1}`}
                placeholderTextColor={c.placeholderText}
                maxLength={100}
                value={o}
                onChangeText={(t) => set({ options: value.options.map((x, j) => (j === i ? t : x)) })}
              />
              {value.options.length > 2 && (
                <Pressable accessibilityRole="button" accessibilityLabel={`删除选项 ${i + 1}`} hitSlop={8} onPress={() => set({ options: value.options.filter((_, j) => j !== i) })}>
                  <Symbol name="minus.circle.fill" size={22} color={c.systemRed} />
                </Pressable>
              )}
            </View>
          </View>
        ))}
        {value.options.length < 5 && (
          <>
            {line}
            <Pressable
              accessibilityRole="button"
              onPress={() => set({ options: [...value.options, ""] })}
              style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, backgroundColor: pressed ? c.systemFill : undefined })}
            >
              <Symbol name="plus.circle.fill" size={22} color={c.systemGreen} />
              <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.label }}>
                添加选项
              </Text>
            </Pressable>
          </>
        )}
      </View>
      <View style={{ borderRadius: 12, borderCurve: "continuous", overflow: "hidden", backgroundColor: c.secondarySystemBackground }}>
        <View style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 8 }}>
          <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.label }}>
            截止
          </Text>
          <Segmented
            label="截止"
            style={{ flex: 1 }}
            options={DEADLINES.map(([key, , label]) => [key, label] as const)}
            value={deadline}
            onChange={(v) => set({ days: DEADLINES.find(([key]) => key === v)?.[1] ?? null })}
          />
        </View>
        {line}
        <View style={{ minHeight: 44, flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingVertical: 6 }}>
          <Text dynamicTypeRamp="body" style={{ flex: 1, fontSize: 17, color: c.label }}>
            成员可见结果
          </Text>
          <Switch
            accessibilityLabel="成员可见结果"
            value={value.membersSeeResults}
            onValueChange={(membersSeeResults) => {
              haptics.selection();
              set({ membersSeeResults });
            }}
          />
        </View>
      </View>
    </View>
  );
}
