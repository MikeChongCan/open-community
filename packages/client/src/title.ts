/** Emoji and what joins or colours them. Code point ranges rather than \p{…}, which Hermes does not read. */
const EMOJI = "[\\u{1F000}-\\u{1FAFF}\\u{2600}-\\u{27BF}\\u{2B00}-\\u{2BFF}\\u{FE0F}\\u{200D}\\u{20E3}]";
const TRAILING = new RegExp(`^([\\s\\S]*?[^\\s])(\\s*)(${EMOJI}(?:${EMOJI}|\\s)*)$`, "u");

/**
 * A title as it is drawn: emoji that end it stay with the last word, so one never wraps onto a line of its own. The
 * space before them becomes a no-break space; with no space (Chinese) a word joiner holds them.
 */
export function titleText(title: string) {
  const found = TRAILING.exec(title.trimEnd());
  if (!found) return title;
  const [, words, space, emoji] = found;
  return `${words}${space ? "\u00A0" : "\u2060"}${emoji!.replace(/\s+/g, "\u00A0")}`;
}
