import type { Brand } from "@terminus/config/brand";

/** One legal document: a title and numbered sections of plain paragraphs. */
export type LegalDoc = { title: string; sections: { heading: string; paragraphs: string[] }[] };

export type LegalKind = "terms" | "privacy" | "refund";

/** The legal documents in one language. */
export type LegalContent = {
  /**
   * A short notice shown above the documents when this language is a machine translation not yet reviewed by a lawyer,
   * written in that language. Null for the source languages (en, zh-CN).
   */
  draftNotice: string | null;
} & Record<LegalKind, LegalDoc>;

/** A locale module: builds its documents from the deployment's brand (name, legal entity, contact email, refund terms). */
export type LegalModule = (b: Brand) => LegalContent;
