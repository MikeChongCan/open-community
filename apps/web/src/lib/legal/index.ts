import type { Brand } from "@terminus/config/brand";
import type { Locale } from "@terminus/i18n";
import { brand } from "@/lib/brand";
import { useLocale } from "@/lib/i18n";
import { en } from "./en";
import { es } from "./es";
import { fr } from "./fr";
import type { LegalContent, LegalKind, LegalModule } from "./types";
import { zhCN } from "./zh-CN";
import { zhTW } from "./zh-TW";

/**
 * Terms of service, privacy policy and refund policy, shown at /terms, /privacy and /refund (the mobile app opens these
 * pages), in the active locale. Long-form legal text lives in one content module per locale rather than in the Lingui
 * catalogs. en and zh-CN are the source texts; zh-TW, es and fr are machine-translated drafts that show a notice.
 *
 * The product name, operating company and contact email come from the deployment's brand (BRAND_NAME,
 * BRAND_LEGAL_ENTITY(_EN), BRAND_SUPPORT_EMAIL; see @terminus/config/brand), and the refund window and progress cap from
 * BRAND_REFUND_DAYS and BRAND_REFUND_MAX_PROGRESS_PERCENT (or BRAND_REFUND_POLICY_ZH / _EN for different wording).
 * zh-CN and zh-TW use the Chinese entity and wording; en, es and fr the English ones. Placeholders show where a deployment
 * has not set them.
 * DRAFT (issue #22): no language, including the purchase terms and refund policy, has been reviewed by a lawyer.
 */

export type { LegalContent, LegalDoc, LegalKind } from "./types";

/** When the documents last changed (local calendar date: year, month 1-12, day). */
export const LEGAL_UPDATED = "2026-12-05";

const MODULES: Record<Locale, LegalModule> = { en, "zh-CN": zhCN, "zh-TW": zhTW, es, fr };

/** The legal documents of one brand in one locale. */
export const legalContent = (locale: Locale, b: Brand = brand): LegalContent => MODULES[locale](b);

const cache = new Map<Locale, LegalContent>();

/** The legal documents for the active locale (this deployment's brand), re-rendering when the locale changes. */
export function useLegalContent(): LegalContent {
  const locale = useLocale();
  let content = cache.get(locale);
  if (!content) {
    content = legalContent(locale);
    cache.set(locale, content);
  }
  return content;
}

/** One legal document for the active locale. */
export const useLegalDoc = (kind: LegalKind) => useLegalContent()[kind];
