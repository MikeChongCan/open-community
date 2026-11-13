/** Dates and times in the words and formats members see (zh-CN). Shared by web and mobile. */

export const formatTime = (d: Date) => d.toLocaleString("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });

export const formatFull = (d: Date) => d.toLocaleString("zh-CN", { year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** "刚刚", "5 分钟前", "3 小时前", "昨天 14:05", "10月3日", "2025年10月3日": times in lists. */
export function formatRelative(d: Date, now = new Date()) {
  const s = (now.getTime() - d.getTime()) / 1000;
  if (s < 60 && s > -60) return "刚刚";
  if (s > 0 && s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s > 0 && s < 6 * 3600) return `${Math.floor(s / 3600)} 小时前`;
  const time = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86_400_000);
  if (days === 0) return `今天 ${time}`;
  if (days === 1) return `昨天 ${time}`;
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
  return d.toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" });
}

/** Chat times: "14:05" today, "10/3 14:05" before. */
export function formatChatTime(d: Date, now = new Date()) {
  const time = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" })} ${time}`;
}
