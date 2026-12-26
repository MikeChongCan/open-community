import { Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { Segmented } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { RADIUS } from "@/lib/style";
import { Trans, useLingui } from "@lingui/react/macro";
import { ph, plural } from "@lingui/core/macro";

/** A poll being written: question, 2–5 options, a deadline in days from now (or none), whether members see results. */
export type PollDraft = { question: string; options: string[]; days: number | null; membersSeeResults: boolean };
export const emptyPoll = (): PollDraft => ({ question: "", options: ["", ""], days: null, membersSeeResults: true });

/** The draft as the API takes it, or null while incomplete. */
export function pollInput(d: PollDraft) {
  const options = d.options.map((o) => o.trim()).filter(Boolean);
  if (!d.question.trim() || options.length < 2) return null;
  return { question: d.question.trim(), options, closesAt: d.days ? new Date(Date.now() + d.days * 86_400_000).toISOString() : null, membersSeeResults: d.membersSeeResults };
}

/** The deadline presets: segment key and days from now (null: no deadline). */
const DEADLINES: [string, number | null][] = [
  ["none", null],
  ["1", 1],
  ["3", 3],
  ["7", 7],
];

/**
 * The composer's poll on iOS: one inset group with hairlines (question, options, "Add option"), the deadline as a
 * segmented control and "Members can see results" as a system switch. No outlined fields.
 */
export function PollEditor({ value, onChange, onRemove }: { value: PollDraft; onChange: (d: PollDraft) => void; onRemove: () => void }) {
  const { t } = useLingui();
  const c = useColors();
  const set = (patch: Partial<PollDraft>) => onChange({ ...value, ...patch });
  const deadlineLabel = (days: number | null) => (days === null ? t`No deadline` : plural(days, { one: "# day", other: "# days" }));
  const line = <View style={{ marginLeft: 16, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />;
  const field = { flex: 1, minHeight: 44, fontSize: 17, color: c.label } as const;
  const deadline = DEADLINES.find(([, days]) => days === value.days)?.[0] ?? "none";
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 4 }}>
        <Symbol name="chart.bar" size={15} color={c.secondaryLabel} />
        <Text dynamicTypeRamp="footnote" style={{ flex: 1, marginLeft: 6, fontSize: 13, color: c.secondaryLabel }}>
          <Trans>Poll</Trans>
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel={t`Remove poll`} hitSlop={10} onPress={onRemove}>
          <Symbol name="xmark.circle.fill" size={20} color={c.tertiaryLabel} />
        </Pressable>
      </View>
      <View style={{ borderRadius: RADIUS.container, borderCurve: "continuous", overflow: "hidden", backgroundColor: c.secondarySystemBackground }}>
        <View style={{ paddingHorizontal: 16 }}>
          <TextInput
            accessibilityLabel={t`Poll question`}
            style={[field, { fontWeight: "600" }]}
            placeholder={t`Poll question`}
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
                accessibilityLabel={t`Option ${ph({ number: i + 1 })}`}
                style={field}
                placeholder={t`Option ${ph({ number: i + 1 })}`}
                placeholderTextColor={c.placeholderText}
                maxLength={100}
                value={o}
                onChangeText={(text) => set({ options: value.options.map((x, j) => (j === i ? text : x)) })}
              />
              {value.options.length > 2 && (
                <Pressable accessibilityRole="button" accessibilityLabel={t`Remove option ${ph({ number: i + 1 })}`} hitSlop={8} onPress={() => set({ options: value.options.filter((_, j) => j !== i) })}>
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
                <Trans>Add option</Trans>
              </Text>
            </Pressable>
          </>
        )}
      </View>
      <View style={{ borderRadius: RADIUS.container, borderCurve: "continuous", overflow: "hidden", backgroundColor: c.secondarySystemBackground }}>
        <View style={{ minHeight: 44, gap: 8, paddingHorizontal: 16, paddingVertical: 10 }}>
          <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.label }}>
            <Trans>Closes</Trans>
          </Text>
          <Segmented
            label={t`Closes`}
            style={{ alignSelf: "stretch" }}
            options={DEADLINES.map(([key, days]) => [key, deadlineLabel(days)] as const)}
            value={deadline}
            onChange={(v) => set({ days: DEADLINES.find(([key]) => key === v)?.[1] ?? null })}
          />
        </View>
        {line}
        <View style={{ minHeight: 44, flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingVertical: 6 }}>
          <Text dynamicTypeRamp="body" style={{ flex: 1, fontSize: 17, color: c.label }}>
            <Trans>Members can see results</Trans>
          </Text>
          <Switch
            trackColor={{ true: c.tint }}
            accessibilityLabel={t`Members can see results`}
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
