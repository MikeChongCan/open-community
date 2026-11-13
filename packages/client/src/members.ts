/** Member directory and profile labels, shared by web and mobile. */

export const PROFILE_FIELD_TYPE_LABELS = {
  short_text: "短文本",
  long_text: "长文本",
  dropdown: "下拉选择",
  link: "链接",
  number: "数字",
  multi_select: "多选",
  location: "地理位置",
  headline: "一句话介绍",
} as const;

export const FILTER_OP_LABELS = {
  is: "是",
  is_not: "不是",
  contains: "包含",
  not_contains: "不包含",
  empty: "为空",
  not_empty: "不为空",
} as const;

/** Human admins and moderators cannot be blocked (the server refuses), so 屏蔽 is not offered for them. */
export const isBlockable = (actor: { kind: "human" | "agent"; role?: "admin" | "moderator" | "member" }) => !(actor.kind === "human" && (actor.role === "admin" || actor.role === "moderator"));

export const ONLINE_LABELS = { online: "在线", idle: "闲置", offline: "离线" } as const;

/** "在线", "闲置", or "最后在线 3 小时前" (or "离线" when never seen). */
export function onlineLabel(online: { status: keyof typeof ONLINE_LABELS; lastSeenAt: Date | null }, now = Date.now()) {
  if (online.status !== "offline" || !online.lastSeenAt) return ONLINE_LABELS[online.status];
  const minutes = Math.floor((now - online.lastSeenAt.getTime()) / 60_000);
  const ago = minutes < 60 * 24 ? `${Math.max(1, Math.floor(minutes / 60))} 小时前` : minutes < 60 * 24 * 30 ? `${Math.floor(minutes / 1440)} 天前` : online.lastSeenAt.toLocaleDateString("zh-CN");
  return `最后在线 ${ago}`;
}

type FieldValue = string | number | string[] | { label: string; lat?: number | null; lng?: number | null };

/** A profile field value as text. */
export function formatFieldValue(value: FieldValue | null | undefined) {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.join("、");
  if (typeof value === "object") return value.label;
  return String(value);
}

/** Readable text colour for a tag chip on its own background `#rrggbb`: near-black on light colours, white on dark. */
export function tagTextColor(background: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(background.trim());
  if (!m) return "#26231f";
  const [r, g, b] = [m[1]!, m[2]!, m[3]!].map((h) => {
    const v = parseInt(h, 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Contrast against white is 1.05 / (L + 0.05), against near-black about (L + 0.05) / 0.02.
  return luminance > 0.18 ? "#26231f" : "#ffffff";
}
