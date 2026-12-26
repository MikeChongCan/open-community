import { Trans, useLingui } from "@lingui/react/macro";
import { calendarDays, dayOf, formatDay, today, zonedInstant, zonedParts } from "@terminus/client";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { pad } from "@/components/events";
import { Chip, ChipRow, Field } from "@/components/ui";

export { defaultEventStart } from "./event-start-default";

/**
 * When the event starts: a day in the next four weeks and a typed time (iOS uses the system date picker,
 * event-start.ios.tsx), both on the clock of the member's zone. Reports null while the time cannot be read.
 */
export function EventStart({ value, onChange, error }: { value: Date | null; onChange: (d: Date | null) => void; error?: string | null }) {
  const { t } = useLingui();
  const days = useMemo(() => calendarDays(today(), 28), []);
  const [day, setDay] = useState(() => (value ? Math.max(0, days.indexOf(dayOf(value))) : 1));
  const [time, setTime] = useState(() => (value ? `${pad(zonedParts(value).hour)}:${pad(zonedParts(value).minute)}` : "19:30"));
  const m = /^([01]?\d|2[0-3])[:：]([0-5]\d)$/.exec(time.trim());
  const at = m ? zonedInstant(days[day]!, Number(m[1]), Number(m[2])).getTime() : null;
  const dayLabel = (d: string, i: number) => {
    const date = formatDay(d, { month: "numeric", day: "numeric" });
    return i === 0 ? t`Today, ${date}` : i === 1 ? t`Tomorrow, ${date}` : formatDay(d, { weekday: "short", month: "numeric", day: "numeric" });
  };
  // Report when the moment changes, whatever function the parent passes this time.
  const report = useEffectEvent(onChange);
  useEffect(() => report(at === null ? null : new Date(at)), [at]);
  return (
    <>
      <View className="gap-2">
        <Text className="text-sm font-medium text-foreground"><Trans>Date</Trans></Text>
        <ChipRow>
          {days.map((d, i) => (
            <Chip key={i} label={dayLabel(d, i)} selected={day === i} onPress={() => setDay(i)} />
          ))}
        </ChipRow>
      </View>
      <View className="w-48">
        <Field label={t`Start time`} value={time} onChangeText={setTime} keyboardType="numbers-and-punctuation" maxLength={5} error={!time.trim() ? null : !m ? t`Enter a time like 19:30` : error} />
      </View>
    </>
  );
}
