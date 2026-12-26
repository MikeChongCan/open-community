import { i18n } from "@lingui/core";
import { contrastRatio, HEX_COLOR, MIN_BRAND_CONTRAST, oklabToHex, toOklab } from "@terminus/contract";
import { formatDate } from "./format";
import { formatList, translatedLabels } from "./labels";

/** Member directory and profile labels (translated when read), shared by web and mobile. */

export const PROFILE_FIELD_TYPE_LABELS = translatedLabels({
  short_text: /* i18n */ { id: "Short text", comment: "Profile field type" },
  long_text: /* i18n */ { id: "Long text", comment: "Profile field type" },
  dropdown: /* i18n */ { id: "Dropdown", comment: "Profile field type" },
  link: /* i18n */ { id: "Link", comment: "Profile field type" },
  number: /* i18n */ { id: "Number", comment: "Profile field type" },
  multi_select: /* i18n */ { id: "Multiple choice", comment: "Profile field type" },
  location: /* i18n */ { id: "Location", comment: "Profile field type: a place on the map" },
  headline: /* i18n */ { id: "Headline", comment: "Profile field type: a one-line introduction" },
});

export const FILTER_OP_LABELS = translatedLabels({
  is: /* i18n */ { id: "is", comment: "Member directory filter operator, e.g. City is Paris" },
  is_not: /* i18n */ { id: "is not", comment: "Member directory filter operator" },
  contains: /* i18n */ { id: "contains", comment: "Member directory filter operator" },
  not_contains: /* i18n */ { id: "doesn't contain", comment: "Member directory filter operator" },
  empty: /* i18n */ { id: "is empty", comment: "Member directory filter operator" },
  not_empty: /* i18n */ { id: "is not empty", comment: "Member directory filter operator" },
});

/** Human admins and moderators cannot be blocked (the server refuses), so Block is not offered for them. */
export const isBlockable = (actor: { kind: "human" | "agent"; role?: "admin" | "moderator" | "member" }) => !(actor.kind === "human" && (actor.role === "admin" || actor.role === "moderator"));

export const ONLINE_LABELS = translatedLabels({
  online: /* i18n */ { id: "Online", comment: "Presence" },
  idle: /* i18n */ { id: "Away", comment: "Presence: online but idle" },
  offline: /* i18n */ { id: "Offline", comment: "Presence" },
});

/** "Online", "Away", or "Last seen 3 hours ago" (or "Offline" when never seen). */
export function onlineLabel(online: { status: keyof typeof ONLINE_LABELS; lastSeenAt: Date | null }, now = Date.now()) {
  if (online.status !== "offline" || !online.lastSeenAt) return ONLINE_LABELS[online.status];
  const minutes = Math.floor((now - online.lastSeenAt.getTime()) / 60_000);
  if (minutes < 60 * 24) return i18n._(/* i18n */ { id: "Last seen {count, plural, one {# hour ago} other {# hours ago}}", values: { count: Math.max(1, Math.floor(minutes / 60)) } });
  if (minutes < 60 * 24 * 30) return i18n._(/* i18n */ { id: "Last seen {count, plural, one {# day ago} other {# days ago}}", values: { count: Math.floor(minutes / 1440) } });
  return i18n._(/* i18n */ { id: "Last seen {date}", values: { date: formatDate(online.lastSeenAt) } });
}

type FieldValue = string | number | string[] | { label: string; lat?: number | null; lng?: number | null };

/** A profile field value as text (a list in the active language's style). */
export function formatFieldValue(value: FieldValue | null | undefined) {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return formatList(value);
  if (typeof value === "object") return value.label;
  return String(value);
}

const TAG_INK = "#26231f";

/**
 * Readable text colour for a tag chip on its own background `#rrggbb`: white on dark colours, near-black on light ones,
 * black for the few in between where near-black falls short of 4.5:1.
 */
export function tagTextColor(background: string): string {
  const hex = `#${background.trim().replace(/^#/, "")}`;
  if (!HEX_COLOR.test(hex)) return TAG_INK;
  if (contrastRatio("#ffffff", hex) >= MIN_BRAND_CONTRAST) return "#ffffff";
  return contrastRatio(TAG_INK, hex) >= MIN_BRAND_CONTRAST ? TAG_INK : "#000000";
}

/** OKLab lightness of the dark theme's tag chip and of the text on it, and the most colour either may carry. */
const DARK_TAG = { background: 0.31, text: 0.9, chroma: 0.07 };

/**
 * A tag's chip in one theme, from the one colour an admin gave it. Light: that colour, with ink or white on it. Dark: a
 * deep tint of the same hue under light text of that hue, so a pale tag does not glare on a dark card.
 */
export function tagColors(color: string, theme: "light" | "dark"): { background: string; text: string } {
  if (theme === "light") return { background: color, text: tagTextColor(color) };
  // Anything that is not a colour gets the grey chip.
  const [, a, b] = HEX_COLOR.test(color) ? toOklab(color) : [0, 0, 0];
  // A pale colour carries little chroma: lift it, so its hue still tells the tags apart.
  const chroma = Math.min(Math.hypot(a, b) * 1.8, DARK_TAG.chroma);
  const hue = Math.atan2(b, a);
  const at = (lightness: number) => oklabToHex([lightness, chroma * Math.cos(hue), chroma * Math.sin(hue)]);
  return { background: at(DARK_TAG.background), text: at(DARK_TAG.text) };
}
