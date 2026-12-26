import { isSentAndDeleted, withAttempt, withoutAttempt } from "@terminus/client";
import type { DraftStore } from "./drafts";
import { attemptsOf, type Tried } from "./stored-attempts";

/** The blank a new member's draft introduction leaves: a closing ellipsis, or the Chinese "……" anywhere. */
const blankOf = (text: string) => /……(?!…)|(?:…|\.\.\.)(?=\s*$)/.exec(text);

/** Their own words by now: not the draft as we wrote it, and no sentence left half said. */
export function introReady(text: string, draft: string): boolean {
  const own = text.trim();
  return !!own && own !== draft.trim() && !blankOf(own);
}

/**
 * The blank to select so that typing replaces it. A space is put before it where the language needs one, so the words
 * do not run into the sentence.
 */
export function selectBlank(text: string): { text: string; start: number; end: number } | null {
  const blank = blankOf(text);
  if (!blank) return null;
  const space = /[\p{Script=Latin}\p{N}]$/u.test(text.slice(0, blank.index)) ? " " : "";
  const start = blank.index + space.length;
  return { text: text.slice(0, blank.index) + space + text.slice(blank.index), start, end: start + blank[0].length };
}

/** The welcome introduction as kept until it is out. */
export type IntroDraft = Tried & { text?: string };

/** Posts the introduction, under the key an earlier unanswered send of the same post had. The draft goes once it is out. */
export async function sendIntro<P>(store: Pick<DraftStore, "own" | "flush">, text: string, post: P, newKey: () => string, call: (post: P & { clientKey: string }) => Promise<unknown>) {
  const own = store.own();
  const attempts = withAttempt(attemptsOf(own.get<IntroDraft>("intro")), post, newKey);
  const { key } = attempts[attempts.length - 1]!;
  own.set<IntroDraft>("intro", { text, attempts });
  store.flush();
  try {
    await call({ ...post, clientKey: key });
  } catch (error) {
    if (isSentAndDeleted(error)) own.set<IntroDraft>("intro", (kept) => kept && { ...kept, attempts: withoutAttempt(attemptsOf(kept), key), attempt: undefined });
    throw error;
  }
  own.set("intro", undefined);
}
