import { useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { pad, WEEKDAYS } from "@/components/events";
import { Chip, ChipRow, Field } from "@/components/ui";

export { defaultEventStart } from "./event-start-default";

/**
 * When the event starts: a day in the next four weeks and a typed time (iOS uses the system date picker,
 * event-start.ios.tsx). Reports null while the time cannot be read.
 */
export function EventStart({ value, onChange, error }: { value: Date | null; onChange: (d: Date | null) => void; error?: string | null }) {
  const days = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return Array.from({ length: 28 }, (_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + i));
  }, []);
  const [day, setDay] = useState(() => (value ? Math.max(0, days.findIndex((d) => d.toDateString() === value.toDateString())) : 1));
  const [time, setTime] = useState(() => (value ? `${pad(value.getHours())}:${pad(value.getMinutes())}` : "19:30"));
  const m = /^([01]?\d|2[0-3])[:：]([0-5]\d)$/.exec(time.trim());
  const at = m ? new Date(days[day]!.getFullYear(), days[day]!.getMonth(), days[day]!.getDate(), Number(m[1]), Number(m[2])).getTime() : null;
  // Report when the moment changes (not on every render: onChange is a new function each time).
  useEffect(() => onChange(at === null ? null : new Date(at)), [at]);
  return (
    <>
      <View className="gap-2">
        <Text className="text-sm font-medium text-foreground">日期</Text>
        <ChipRow>
          {days.map((d, i) => (
            <Chip key={i} label={`${i === 0 ? "今天" : i === 1 ? "明天" : WEEKDAYS[d.getDay()]} ${d.getMonth() + 1}/${d.getDate()}`} selected={day === i} onPress={() => setDay(i)} />
          ))}
        </ChipRow>
      </View>
      <View className="w-28">
        <Field label="开始时间" value={time} onChangeText={setTime} keyboardType="numbers-and-punctuation" maxLength={5} error={!time.trim() ? null : !m ? "时间写成 19:30 这样" : error} />
      </View>
    </>
  );
}
