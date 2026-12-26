/** What the server was asked to create, as text, and the `clientKey` it was asked with. */
export type Attempt = { key: string; content: string };

/**
 * How many unconfirmed sends a draft remembers. One is added only when different words are sent and not confirmed, and a
 * confirmed send ends the draft, so real use stays far below; the bound keeps a stored draft from growing without end.
 * The one sent longest ago is forgotten first.
 */
export const MAX_ATTEMPTS = 20;

/**
 * The attempts of a draft with the one to send `content` as last: an earlier one while the content is the same, so a
 * retry whose first answer was lost finds what was saved; a new one, with `newKey()`, for anything else. The server
 * answers a used key with what it first saved, so changed words sent with it would be lost without a sign.
 */
export function withAttempt(attempts: Attempt[], content: unknown, newKey: () => string): [...Attempt[], Attempt] {
  const text = JSON.stringify(content);
  const same = attempts.find((a) => a.content === text);
  return [...attempts.filter((a) => a !== same).slice(1 - MAX_ATTEMPTS), same ?? { key: newKey(), content: text }];
}

/** The attempts without the one sent with `key`, which the server refused for good. The others may still be what it saved. */
export const withoutAttempt = (attempts: Attempt[], key: string) => attempts.filter((a) => a.key !== key);

/** The API refused a retry because what it had created was deleted since. Sending it again needs a new key. */
export const isSentAndDeleted = (error: unknown) => (error as { data?: { reason?: string } | null } | null)?.data?.reason === "POST_ALREADY_SENT_DELETED";
