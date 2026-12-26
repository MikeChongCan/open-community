import type { Messages } from "@lingui/core";
import type { Locale } from "./index";

/** The shared catalog (contract errors, notification labels, @terminus/client words) for one locale, loaded on demand. */
export async function loadSharedMessages(locale: Locale): Promise<Messages> {
  switch (locale) {
    case "zh-CN":
      return (await import("../locales/shared/zh-CN")).messages;
    case "zh-TW":
      return (await import("../locales/shared/zh-TW")).messages;
    case "es":
      return (await import("../locales/shared/es")).messages;
    case "fr":
      return (await import("../locales/shared/fr")).messages;
    default:
      return (await import("../locales/shared/en")).messages;
  }
}
