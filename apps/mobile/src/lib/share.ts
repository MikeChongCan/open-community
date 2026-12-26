import { Platform, Share } from "react-native";
import { webUrl } from "./api";
import { notice } from "./confirm";
import { t } from "@lingui/core/macro";

/** Share a page of the community (a post, an event): the system share sheet, or copy the link in a browser without one. */
export async function shareLink(path: string, title?: string) {
  const url = `${webUrl.replace(/\/$/, "")}${path}`;
  if (Platform.OS === "web" && !(globalThis.navigator as Navigator | undefined)?.share) {
    await globalThis.navigator?.clipboard?.writeText(url).catch(() => {});
    notice(t`Link copied`);
    return;
  }
  await Share.share(Platform.OS === "ios" ? { url, title } : { message: title ? `${title}\n${url}` : url, title }).catch(() => {});
}
