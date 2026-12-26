import type MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import type MaterialIcons from "@expo/vector-icons/MaterialIcons";
import type { ComponentProps } from "react";

/** The SF Symbol names the screens use, as Android's Material icons (components/symbol.android.tsx). Data only, so a test can read it. */
type MaterialName = ComponentProps<typeof MaterialIcons>["name"];
type CommunityName = ComponentProps<typeof MaterialCommunityIcons>["name"];

/** Rounded speech-bubble glyphs (MaterialCommunityIcons `chat-outline` / `chat`, not sharp square MD2 bubbles). */
export const communityIcons: Record<string, CommunityName> = {
  "bubble.left": "chat-outline",
  "bubble.right": "chat-outline",
  "bubble.left.fill": "chat",
};
/**
 * Android draws Material icons (the Material Design icon set, filled and outlined styles) for the SF Symbol names the
 * screens use, so every glyph matches the system and the navigation bar. A `.fill` SF name maps to the filled icon,
 * the plain name to the outlined one, as Material pairs them for selected / unselected states.
 */
export const materialIcons: Record<string, MaterialName> = {
  // People
  person: "person-outline", "person.fill": "person", "person.2": "people-outline", "person.2.fill": "people",
  "person.3": "groups", "person.3.fill": "groups", "person.crop.circle": "account-circle", "person.crop.circle.fill": "account-circle",
  "person.badge.plus": "person-add-alt", "person.slash": "person-off",
  // Notifications, settings, places
  bell: "notifications-none", "bell.fill": "notifications", "bell.slash": "notifications-off", "bell.slash.fill": "notifications-off",
  gearshape: "settings", "gearshape.fill": "settings", creditcard: "credit-card", calendar: "event", "calendar.badge.plus": "event-available",
  "calendar.badge.exclamationmark": "event-busy", book: "menu-book", "book.closed": "menu-book", "book.fill": "menu-book",
  graduationcap: "school", lock: "lock-outline", "lock.fill": "lock", "lock.open": "lock-open", "lock.open.fill": "lock-open",
  globe: "public", house: "home", "house.fill": "home", "square.grid.2x2": "grid-view", "square.grid.2x2.fill": "grid-view",
  mappin: "location-on", "mappin.and.ellipse": "location-on", location: "location-on", iphone: "smartphone",
  "sun.max": "light-mode", moon: "dark-mode", shield: "shield", "checkmark.shield": "verified-user", "checkmark.shield.fill": "verified-user",
  // Actions
  mic: "mic", "mic.slash": "mic-off", "video.slash": "videocam-off", "arrow.triangle.2.circlepath.camera": "flip-camera-ios", "phone.down.fill": "call-end",
  magnifyingglass: "search", xmark: "close", "xmark.circle": "highlight-off", "xmark.circle.fill": "cancel", checkmark: "check",
  "checkmark.circle": "check-circle-outline", "checkmark.circle.fill": "check-circle", "checkmark.seal.fill": "verified",
  "checkmark.square.fill": "check-box", square: "check-box-outline-blank", circle: "radio-button-unchecked",
  "chevron.right": "chevron-right", "chevron.left": "chevron-left", "chevron.down": "expand-more", "chevron.up": "expand-less",
  "chevron.up.chevron.down": "unfold-more", "arrow.left": "arrow-back", "arrow.up": "arrow-upward", "arrow.up.circle.fill": "arrow-circle-up", "arrow.right": "arrow-forward",
  "arrow.up.right": "open-in-new", paperplane: "send", "paperplane.fill": "send", photo: "image", "photo.fill": "image",
  "photo.on.rectangle": "photo-library", image: "image", camera: "photo-camera",
  "square.and.pencil": "edit-square", compose: "edit-square", pencil: "edit", trash: "delete-outline", flag: "outlined-flag", "flag.fill": "flag",
  "hand.wave": "waving-hand", "hand.raised": "back-hand", "hand.thumbsup": "thumb-up-off-alt", "hand.thumbsup.fill": "thumb-up-alt",
  "hand.thumbsdown": "thumb-down-off-alt", envelope: "mail-outline", "envelope.fill": "mail", "envelope.open": "drafts",
  "bubble.left": "chat-bubble-outline", "bubble.right": "chat-bubble-outline", "bubble.left.fill": "chat-bubble",
  "bubble.left.and.bubble.right": "forum", "bubble.left.and.bubble.right.fill": "forum", "text.bubble": "comment", "text.bubble.fill": "comment",
  sparkles: "auto-awesome", star: "star-outline", "star.fill": "star", trophy: "emoji-events", "trophy.fill": "emoji-events",
  video: "videocam", "video.fill": "videocam", "dot.radiowaves.left.and.right": "sensors", "stop.circle": "stop-circle", link: "link",
  clock: "schedule", "clock.arrow.circlepath": "history", hourglass: "hourglass-empty", pin: "push-pin", "pin.fill": "push-pin", "pin.slash": "push-pin",
  ellipsis: "more-vert", "ellipsis.circle": "more-vert", plus: "add", "plus.circle": "add-circle-outline", "plus.circle.fill": "add-circle",
  "face.smiling": "add-reaction", heart: "favorite-border", "heart.fill": "favorite", bookmark: "bookmark-border", "bookmark.fill": "bookmark",
  "bookmark.slash": "bookmark-remove", "square.and.arrow.up": "share", "square.and.arrow.down": "file-download", "play.fill": "play-arrow", "play.circle": "play-circle-outline",
  "play.circle.fill": "play-circle", paperclip: "attach-file", "doc.on.doc": "content-copy", "arrow.clockwise": "refresh",
  "rectangle.portrait.and.arrow.right": "logout", "speaker.slash": "volume-off", nosign: "block", megaphone: "campaign",
  "chart.bar": "bar-chart", poll: "poll", "line.3.horizontal.decrease": "filter-list", "line.3.horizontal.decrease.circle": "filter-list",
  "line.3.horizontal.decrease.circle.fill": "filter-list", "slider.horizontal.3": "tune", "wifi.slash": "wifi-off",
  // Status and info
  "exclamationmark.circle": "error-outline", "exclamationmark.triangle": "warning-amber", "info.circle": "info-outline",
  "questionmark.circle": "help-outline", "questionmark.folder": "folder-off", "list.bullet": "list", "rectangle.stack": "layers",
  "doc.text": "description", doc: "insert-drive-file", "doc.fill": "insert-drive-file", "x.pdf": "picture-as-pdf",
  "arrow.uturn.left": "undo", "arrowshape.turn.up.left": "reply", eye: "visibility", "eye.slash": "visibility-off", at: "alternate-email",
  number: "tag", medal: "military-tech", "medal.fill": "military-tech", rosette: "workspace-premium", title: "title", report: "report-gmailerrorred",
};
