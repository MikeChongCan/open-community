import type { Client } from "@terminus/client";

export type EventSummary = Awaited<ReturnType<Client["events"]["list"]>>["items"][number];
export type EventDetail = Awaited<ReturnType<Client["events"]["get"]>>;
export type EventReminder = NonNullable<EventDetail["reminders"]>[number];
export type Recurrence = { freq: "daily" | "weekly" | "monthly" | "yearly"; interval: number; byWeekday?: number[]; until?: string; count?: number };

/** The viewer's own time zone: events are shown in it (design: 按本人时区显示). */
export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export const WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
/** Monday = 0. */
export const weekdayOf = (d: Date) => (d.getDay() + 6) % 7;

const pad = (n: number) => String(n).padStart(2, "0");
export const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const zoneName = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZoneName: "shortOffset" }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? "";

/** "10月17日 周六 · 20:00–21:30（GMT+8）", in the viewer's time zone. */
export function eventWhen(e: { startsAt: Date; endsAt: Date }, opts: { zone?: boolean } = { zone: true }) {
  const s = e.startsAt;
  const end = e.endsAt;
  const day = `${s.getMonth() + 1}月${s.getDate()}日 ${WEEKDAYS[weekdayOf(s)]}`;
  const range = sameDay(s, end) ? `${hm(s)}–${hm(end)}` : `${hm(s)} – ${end.getMonth() + 1}月${end.getDate()}日 ${hm(end)}`;
  return `${day} · ${range}${opts.zone ? `（${zoneName(s)}）` : ""}`;
}

/** The date block on event cards: month, day, weekday (or "每周日" for weekly series). */
export function dateBlock(e: Pick<EventSummary, "startsAt" | "series">) {
  const d = e.startsAt;
  const rule = e.series?.rule as Recurrence | undefined;
  return { month: `${d.getMonth() + 1}月`, day: pad(d.getDate()), week: rule?.freq === "weekly" ? `每${WEEKDAYS[weekdayOf(d)]}` : WEEKDAYS[weekdayOf(d)] };
}

export function locationLabel(e: Pick<EventSummary, "location">) {
  const l = e.location;
  if (l.type === "in_person") return l.address || "线下";
  if (l.type === "online") return l.url ? "线上" : l.urlHidden ? "线上（报名后可见链接）" : "线上";
  return "地点待定";
}

const FREQ = { daily: "天", weekly: "周", monthly: "个月", yearly: "年" } as const;
/** "每 2 周的周一、周四，共 8 次" */
export function ruleLabel(rule: Recurrence) {
  const every = rule.interval > 1 ? `每 ${rule.interval} ${FREQ[rule.freq]}` : { daily: "每天", weekly: "每周", monthly: "每月", yearly: "每年" }[rule.freq];
  const days = rule.freq === "weekly" && rule.byWeekday?.length ? `的${rule.byWeekday.map((d) => WEEKDAYS[d]).join("、")}` : "";
  const end = rule.count ? `，共 ${rule.count} 次` : rule.until ? `，到 ${rule.until}` : "";
  return `${every}${days}${end}`;
}

export const RSVP_LABELS = { going: "已报名", waitlist: "候补中", not_going: "不参加" } as const;
export const AUDIENCE_LABELS = { going: "已报名的人", not_going: "不参加的人", invited: "所有受邀者" } as const;
export const RSVP_MODE_LABELS = {
  self: { label: "成员自行报名", hint: "活动发布后，成员自己决定是否报名" },
  auto: { label: "自动为空间成员报名", hint: "发布时所有空间成员自动报名（满额为止），之后加入的成员也一样" },
  invited: { label: "向空间成员发送邀请", hint: "发布时向所有空间成员发邀请，由成员回复；之后加入的成员自动收到邀请" },
} as const;

/** When a reminder goes out, in words: "开始前 1 天" / "结束后 1 小时". */
export function offsetLabel(r: { anchor: "start" | "end"; offsetMinutes: number }) {
  const m = Math.abs(r.offsetMinutes);
  const amount = m % 1440 === 0 ? `${m / 1440} 天` : m % 60 === 0 ? `${m / 60} 小时` : `${m} 分钟`;
  return `${r.anchor === "start" ? "开始" : "结束"}${r.offsetMinutes >= 0 ? "前" : "后"} ${amount}`;
}

/** Saves text as a file (the .ics download). */
export function downloadFile(filename: string, content: string, type = "text/calendar;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Start of the month grid (a Monday) and the 6 weeks after it; or one week. */
export function calendarRange(anchor: Date, mode: "month" | "week") {
  const first = mode === "month" ? new Date(anchor.getFullYear(), anchor.getMonth(), 1) : new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
  const start = new Date(first);
  start.setDate(first.getDate() - weekdayOf(first));
  const days = mode === "month" ? 42 : 7;
  const end = new Date(start);
  end.setDate(start.getDate() + days);
  return { start, end, days };
}

export const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

const wallFormatters = new Map<string, Intl.DateTimeFormat>();
function wallParts(d: Date, tz: string) {
  let f = wallFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
    wallFormatters.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, Number(x.value)]));
  return { year: p.year!, month: p.month!, day: p.day!, hour: p.hour! % 24, minute: p.minute! };
}

/** A Date as the value of an `<input type="datetime-local">` showing its wall-clock time in a time zone. */
export function toWallInput(d: Date, tz: string) {
  const p = wallParts(d, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/** The instant a `datetime-local` value means in a time zone (the host may plan in another zone than their own). */
export function fromWallInput(value: string, tz: string) {
  const [date, time] = value.split("T");
  const [y, m, d] = date!.split("-").map(Number);
  const [h, min] = (time ?? "00:00").split(":").map(Number);
  const guess = Date.UTC(y!, m! - 1, d!, h!, min!);
  const offset = (at: number) => {
    const p = wallParts(new Date(at), tz);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(at / 60_000) * 60_000;
  };
  return new Date(guess - offset(guess - offset(guess)));
}

/** Time zones offered in the event form (plus the viewer's and the event's own). */
export const COMMON_TIME_ZONES = ["Asia/Shanghai", "Asia/Hong_Kong", "Asia/Taipei", "Asia/Tokyo", "Asia/Singapore", "Europe/London", "Europe/Berlin", "America/New_York", "America/Los_Angeles", "Australia/Sydney", "UTC"];

/** Every IANA zone the browser knows, falling back to the common ones. */
export function allTimeZones(extra: (string | null | undefined)[] = []) {
  let all: string[] = [];
  try {
    all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    all = [];
  }
  return [...new Set([...extra.filter((z): z is string => !!z), ...COMMON_TIME_ZONES, ...all])];
}

function zoneParts(d: Date, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", weekday: "short", timeZoneName: "shortOffset" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), time: `${p.hour === "24" ? "00" : p.hour}:${p.minute}`, offset: p.timeZoneName ?? "" };
}

/** "10月17日 周六 · 20:00–21:30（GMT+8）" as the wall clock of a given time zone. */
export function eventWhenIn(e: { startsAt: Date; endsAt: Date }, tz: string) {
  const s = zoneParts(e.startsAt, tz);
  const t = zoneParts(e.endsAt, tz);
  const weekday = WEEKDAYS[(new Date(Date.UTC(s.y, s.m - 1, s.d)).getUTCDay() + 6) % 7];
  const sameDate = s.y === t.y && s.m === t.m && s.d === t.d;
  const range = sameDate ? `${s.time}–${t.time}` : `${s.time} – ${t.m}月${t.d}日 ${t.time}`;
  return `${s.m}月${s.d}日 ${weekday} · ${range}（${s.offset}）`;
}

/** "webcal://host/path" for an API path, so Apple Calendar subscribes; null when there is no path. */
export function webcalUrl(calendarPath: string | null) {
  if (!calendarPath) return null;
  const base = new URL(calendarPath, window.location.origin);
  return base.href.replace(/^https?:/, "webcal:");
}
export function calendarHttpUrl(calendarPath: string | null) {
  return calendarPath ? new URL(calendarPath, window.location.origin).href : null;
}
