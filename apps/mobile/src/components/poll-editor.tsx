import { Pressable, Text, TextInput, View } from "react-native";
import { Symbol } from "@/components/symbol";
import { Chip, ChipRow } from "@/components/ui";
import { useColors } from "@/lib/colors";
import { Trans, useLingui } from "@lingui/react/macro";
import { ph, plural } from "@lingui/core/macro";
import { RIPPLE } from "@/lib/style";

/** A poll being written: question, 2–5 options, a deadline in days from now (or none), whether members see results. */
export type PollDraft = { question: string; options: string[]; days: number | null; membersSeeResults: boolean };
export const emptyPoll = (): PollDraft => ({ question: "", options: ["", ""], days: null, membersSeeResults: true });

/** The draft as the API takes it, or null while incomplete. */
export function pollInput(d: PollDraft) {
  const options = d.options.map((o) => o.trim()).filter(Boolean);
  if (!d.question.trim() || options.length < 2) return null;
  return { question: d.question.trim(), options, closesAt: d.days ? new Date(Date.now() + d.days * 86_400_000).toISOString() : null, membersSeeResults: d.membersSeeResults };
}

/** The deadline presets, in days from now (null: no deadline). */
const DEADLINES = [null, 1, 3, 7] as const;

/** The composer's poll part (design v0.4 composer board). On phones the deadline is a few presets. */
export function PollEditor({ value, onChange, onRemove }: { value: PollDraft; onChange: (d: PollDraft) => void; onRemove: () => void }) {
  const { t } = useLingui();
  const c = useColors();
  const set = (patch: Partial<PollDraft>) => onChange({ ...value, ...patch });
  const deadlineLabel = (days: number | null) => (days === null ? t`No deadline` : plural(days, { one: "# day", other: "# days" }));
  const input = "h-11 rounded-lg border border-input bg-background px-3 text-body text-foreground";
  return (
    <View className="gap-2 rounded-xl border border-border bg-sidebar p-3">
      <View className="flex-row items-center gap-2">
        <TextInput className={`${input} flex-1 font-medium`} placeholder={t`Poll question`} placeholderTextColor={c.secondaryLabel} maxLength={300} value={value.question} onChangeText={(question) => set({ question })} />
        <Pressable accessibilityRole="button" accessibilityLabel={t`Remove poll`} hitSlop={8} onPress={onRemove} className="size-11 items-center justify-center">
          <Symbol name="xmark" size={18} color={c.secondaryLabel} />
        </Pressable>
      </View>
      {value.options.map((o, i) => (
        <View key={i} className="flex-row items-center gap-2">
          <TextInput
            className={`${input} flex-1`}
            placeholder={t`Option ${ph({ number: i + 1 })}`}
            placeholderTextColor={c.secondaryLabel}
            maxLength={100}
            value={o}
            onChangeText={(text) => set({ options: value.options.map((x, j) => (j === i ? text : x)) })}
          />
          {value.options.length > 2 && (
            <Pressable android_ripple={RIPPLE} hitSlop={2} accessibilityRole="button" accessibilityLabel={t`Remove option ${ph({ number: i + 1 })}`} onPress={() => set({ options: value.options.filter((_, j) => j !== i) })} className="size-11 items-center justify-center">
              <Symbol name="xmark" size={18} color={c.secondaryLabel} />
            </Pressable>
          )}
        </View>
      ))}
      {value.options.length < 5 && (
        <Pressable android_ripple={RIPPLE} hitSlop={6} accessibilityRole="button" onPress={() => set({ options: [...value.options, ""] })} className="h-9 flex-row items-center gap-1 self-start">
          <Symbol name="plus" size={16} color={c.tint} />
          <Text className="text-sm text-accent-foreground">
            <Trans>Add option</Trans>
          </Text>
        </Pressable>
      )}
      <Text className="text-meta text-muted-foreground">
        <Trans>Closes</Trans>
      </Text>
      <ChipRow>
        {DEADLINES.map((days) => (
          <Chip key={String(days)} label={deadlineLabel(days)} selected={value.days === days} onPress={() => set({ days })} />
        ))}
      </ChipRow>
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: value.membersSeeResults }} onPress={() => set({ membersSeeResults: !value.membersSeeResults })} className="min-h-11 flex-row items-center gap-2">
        <Symbol name={value.membersSeeResults ? "checkmark.square.fill" : "square"} fallback={value.membersSeeResults ? "checkbox" : "square-outline"} size={20} color={c.label} />
        <Text className="flex-1 text-sm text-foreground">
          <Trans>Members can see results</Trans>
        </Text>
      </Pressable>
    </View>
  );
}
