import type { Attempt } from "@terminus/client";

/** What a stored draft holds of its sends that no answer confirmed (see `withAttempt`). */
export type Tried = {
  attempts?: Attempt[];
  /** Drafts stored before December 2026 kept only their last attempt. */
  attempt?: Attempt;
};

export const attemptsOf = (draft: Tried | undefined): Attempt[] => draft?.attempts ?? (draft?.attempt ? [draft.attempt] : []);
