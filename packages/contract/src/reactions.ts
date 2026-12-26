/**
 * The fixed reaction set for posts and comments (design v0.4). Admins turn single
 * reactions off; chat messages and DMs keep the full emoji picker. Stored by emoji in `reactions.emoji`.
 * `label` is the English name (what the API sends); `message` is the same name as a Lingui descriptor for callers to
 * translate with their own `i18n`.
 */
export const REACTIONS = [
  { key: "like", emoji: "👍", label: "Like", message: /* i18n */ { id: "Like", comment: "Reaction name" } },
  { key: "celebrate", emoji: "🎉", label: "Celebrate", message: /* i18n */ { id: "Celebrate", comment: "Reaction name" } },
  { key: "support", emoji: "🙌", label: "Support", message: /* i18n */ { id: "Support", comment: "Reaction name" } },
  { key: "love", emoji: "❤️", label: "Love", message: /* i18n */ { id: "Love", comment: "Reaction name" } },
  { key: "insightful", emoji: "💡", label: "Insightful", message: /* i18n */ { id: "Insightful", comment: "Reaction name" } },
  { key: "funny", emoji: "😂", label: "Funny", message: /* i18n */ { id: "Funny", comment: "Reaction name" } },
] as const;

export type ReactionKey = (typeof REACTIONS)[number]["key"];
export const REACTION_KEYS = REACTIONS.map((r) => r.key) as [ReactionKey, ...ReactionKey[]];

/** The reaction for an emoji or key ("❤" without its variation selector counts as ❤️). */
export const reactionOf = (emojiOrKey: string) => {
  const v = emojiOrKey === "❤" ? "❤️" : emojiOrKey;
  return REACTIONS.find((r) => r.emoji === v || r.key === v) ?? null;
};
