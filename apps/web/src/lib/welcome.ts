import { isSentAndDeleted, withAttempt, withoutAttempt, type Attempt } from "@terminus/client";

/** The ellipsis the prefilled introduction trails off with, in whichever form its language writes it. */
export const trailingEllipsis = (text: string) => /…+$/.exec(text.trim())?.[0];

/** The prefilled introduction is not the member's yet: empty, still our words, or still trailing off. */
export function introUnfinished(text: string, draft: string) {
  const own = text.trim();
  return !own || own === draft.trim() || !!trailingEllipsis(own);
}

/** Sends the introduction, each time under the key an earlier unanswered send of the same post had. */
export function introSender(newKey: () => string) {
  let attempts: Attempt[] = [];
  return async <P, R>(post: P, call: (post: P & { clientKey: string }) => Promise<R>): Promise<R> => {
    const tried = withAttempt(attempts, post, newKey);
    attempts = tried;
    const { key } = tried.at(-1)!;
    try {
      return await call({ ...post, clientKey: key });
    } catch (error) {
      if (isSentAndDeleted(error)) attempts = withoutAttempt(attempts, key);
      throw error;
    }
  };
}
