import * as Haptics from "expo-haptics";

const ios = process.env.EXPO_OS === "ios";
const android = process.env.EXPO_OS === "android";

/** Android's system haptic constants (HapticFeedbackConstants): no vibrate permission, and they follow the system setting. */
const tap = (type: Haptics.AndroidHaptics) => void Haptics.performAndroidHapticsAsync(type).catch(() => {});

/** Feedback is optional: unsupported hardware or system settings must never fail an action. */
export const haptics = {
  /** Picking or toggling something (a segment, a vote option, a switch). */
  selection() {
    if (ios) void Haptics.selectionAsync().catch(() => {});
    else if (android) tap(Haptics.AndroidHaptics.Segment_Tick);
  },
  /** A light tap: like, bookmark, send. */
  light() {
    if (ios) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    else if (android) tap(Haptics.AndroidHaptics.Context_Click);
  },
  success() {
    if (ios) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    else if (android) tap(Haptics.AndroidHaptics.Confirm);
  },
  warning() {
    if (ios) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    else if (android) tap(Haptics.AndroidHaptics.Long_Press);
  },
  error() {
    if (ios) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
    else if (android) tap(Haptics.AndroidHaptics.Reject);
  },
};
