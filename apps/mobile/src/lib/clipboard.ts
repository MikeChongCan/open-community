import * as Clipboard from "expo-clipboard";
import { Platform, ToastAndroid } from "react-native";
import { haptics } from "./haptics";

export async function copyText(text: string) {
  if (!text.trim()) return;
  try {
    const copied = await Clipboard.setStringAsync(text);
    if (!copied) throw new Error("Clipboard write failed");
    haptics.success();
    // notice uses a blocking Alert; copying must not open one.
    if (Platform.OS === "android") ToastAndroid.show("已拷贝", ToastAndroid.SHORT);
  } catch {
    haptics.error();
    if (Platform.OS === "android") ToastAndroid.show("拷贝失败，请重试", ToastAndroid.SHORT);
  }
}
