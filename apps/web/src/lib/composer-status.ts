/*
 * What the composer's one status line says. It shows one problem at most: the one about the member's last act. While it
 * does, facts that would contradict or repeat it are left out, but not who will see the post if it can be sent now.
 */

export type StatusTone = "problem" | "plain" | "fact";
export type StatusPart = { text: string; tone: StatusTone };

/** Each sentence is already in the member's language; null where it does not apply. */
export type StatusInput = {
  /** Another draft was asked for and this one, not being on the device, stayed. */
  refusedSwitch: string | null;
  /** What became of the last send. */
  failure: string | null;
  /** Why it cannot be sent, and whether that is something to put right rather than something still to do. */
  blocked: { text: string | null; wrong: boolean } | null;
  sent: string | null;
  /** When it goes out. */
  when: string | null;
  audience: string | null;
  topics: string | null;
  saved: string | null;
  elsewhere: string | null;
};

const part = (text: string | null, tone: StatusTone): StatusPart[] => (text ? [{ text, tone }] : []);

export function composerStatus({ refusedSwitch, failure, blocked, sent, when, audience, topics, saved, elsewhere }: StatusInput): StatusPart[] {
  // A refused switch is cleared by the next send and clears the last send's, so only one of the two is the last act.
  // Something wrong with what is written now came after either.
  const problem = refusedSwitch ?? (blocked?.wrong ? blocked.text : null) ?? failure;
  if (problem) return [...part(problem, "problem"), ...part(sent, "plain"), ...(blocked ? [] : [...part(audience, "fact"), ...part(topics, "fact")])];
  return [...part(blocked?.text ?? null, "plain"), ...part(sent, "plain"), ...[when, audience, topics, saved, elsewhere].flatMap((text) => part(text, "fact"))];
}
