import Ionicons from "@expo/vector-icons/Ionicons";
import type { ComponentProps } from "react";
import type { ColorValue } from "react-native";
import { iconColor } from "@/lib/icon-color";

export type IoniconName = ComponentProps<typeof Ionicons>["name"];

/**
 * `name` is an SF Symbol (drawn natively on iOS, symbol.ios.tsx). Android and the web draw the Ionicons glyph from the
 * map below, or `fallback` when given (use it for SF names the map does not know yet).
 */
export type SymbolProps = { name: string; size?: number; color?: ColorValue; fallback?: IoniconName; weight?: "regular" | "medium" | "semibold" | "bold" };

const icons: Record<string, IoniconName> = {
  // People
  person: "person-outline", "person.fill": "person", "person.2": "people-outline", "person.2.fill": "people",
  "person.crop.circle": "person-circle-outline", "person.crop.circle.fill": "person-circle", "person.badge.plus": "person-add-outline",
  // Notifications, settings, places
  bell: "notifications-outline", "bell.fill": "notifications", "bell.slash": "notifications-off-outline", "bell.slash.fill": "notifications-off",
  gearshape: "settings-outline", "gearshape.fill": "settings", creditcard: "card-outline", calendar: "calendar-outline", "calendar.badge.plus": "calendar-outline",
  book: "book-outline", "book.closed": "book-outline", "book.fill": "book", graduationcap: "school-outline",
  lock: "lock-closed-outline", "lock.fill": "lock-closed", "lock.open": "lock-open-outline", globe: "globe-outline",
  house: "home-outline", "house.fill": "home", "square.grid.2x2": "grid-outline", "square.grid.2x2.fill": "grid",
  mappin: "location-outline", "mappin.and.ellipse": "location-outline", iphone: "phone-portrait-outline",
  "sun.max": "sunny-outline", moon: "moon-outline", shield: "shield-outline", "checkmark.shield": "shield-checkmark-outline",
  // Actions
  mic: "mic", "mic.slash": "mic-off", "video.slash": "videocam-off", "arrow.triangle.2.circlepath.camera": "camera-reverse", "phone.down.fill": "call",
  magnifyingglass: "search", xmark: "close", "xmark.circle.fill": "close-circle", checkmark: "checkmark",
  "checkmark.circle": "checkmark-circle-outline", "checkmark.circle.fill": "checkmark-circle", circle: "ellipse-outline",
  "chevron.right": "chevron-forward", "chevron.left": "chevron-back", "chevron.down": "chevron-down", "chevron.up": "chevron-up",
  "arrow.up": "arrow-up", "arrow.up.circle.fill": "arrow-up-circle", "arrow.right": "arrow-forward", paperplane: "paper-plane-outline",
  "paperplane.fill": "paper-plane", photo: "image-outline", "photo.on.rectangle": "images-outline", camera: "camera-outline",
  "square.and.pencil": "create-outline", pencil: "pencil", trash: "trash-outline", flag: "flag-outline", "flag.fill": "flag",
  "hand.wave": "hand-left-outline", "hand.raised": "hand-left-outline", "hand.thumbsup": "thumbs-up-outline", "hand.thumbsup.fill": "thumbs-up",
  envelope: "mail-outline", "envelope.fill": "mail", "envelope.open": "mail-open-outline",
  "bubble.left": "chatbubble-outline", "bubble.right": "chatbubble-outline", "bubble.left.fill": "chatbubble",
  "bubble.left.and.bubble.right": "chatbubbles-outline", "bubble.left.and.bubble.right.fill": "chatbubbles",
  sparkles: "sparkles-outline", star: "star-outline", "star.fill": "star", trophy: "trophy-outline", "trophy.fill": "trophy",
  video: "videocam-outline", "video.fill": "videocam", "dot.radiowaves.left.and.right": "radio-outline", "stop.circle": "stop-circle-outline", link: "link-outline", clock: "time-outline", pin: "pin-outline", "pin.fill": "pin",
  ellipsis: "ellipsis-horizontal", "ellipsis.circle": "ellipsis-horizontal-circle-outline", plus: "add", "plus.circle.fill": "add-circle",
  "face.smiling": "happy-outline", heart: "heart-outline", "heart.fill": "heart", bookmark: "bookmark-outline", "bookmark.fill": "bookmark",
  "square.and.arrow.up": "share-outline", "square.and.arrow.down": "download-outline", "play.fill": "play", "play.circle": "play-circle-outline", paperclip: "attach",
  "doc.on.doc": "copy-outline", "arrow.clockwise": "refresh-outline", "rectangle.portrait.and.arrow.right": "log-out-outline",
  "speaker.slash": "volume-mute-outline", nosign: "ban-outline", megaphone: "megaphone-outline", "chart.bar": "bar-chart-outline",
  "line.3.horizontal.decrease": "filter-outline", "slider.horizontal.3": "options-outline",
  // Status and info
  "wifi.slash": "cloud-offline-outline", "exclamationmark.circle": "alert-circle-outline", "exclamationmark.triangle": "warning-outline", "info.circle": "information-circle-outline",
  "questionmark.circle": "help-circle-outline", "list.bullet": "list-outline", "rectangle.stack": "layers-outline",
  "doc.text": "document-text-outline", doc: "document-outline", "arrow.uturn.left": "arrow-undo-outline", "arrowshape.turn.up.left": "return-up-back-outline",
  eye: "eye-outline", "eye.slash": "eye-off-outline", at: "at-outline", number: "keypad-outline", medal: "medal-outline", rosette: "ribbon-outline",
};

/** Ionicons weights are fixed; `weight` only changes the iOS symbol. */
export function Symbol({ name, size = 20, color, fallback }: SymbolProps) {
  return <Ionicons name={fallback ?? icons[name] ?? "ellipsis-horizontal"} size={size} color={iconColor(color)} accessible={false} />;
}
