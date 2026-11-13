/**
 * The fixed reaction set for posts and comments (design v0.4). Admins turn single
 * reactions off; chat messages and DMs keep the full emoji picker. Stored by emoji in `reactions.emoji`.
 */
export const REACTIONS = [
  { key: "like", emoji: "👍", label: "赞" },
  { key: "celebrate", emoji: "🎉", label: "庆祝" },
  { key: "support", emoji: "🙌", label: "支持" },
  { key: "love", emoji: "❤️", label: "喜欢" },
  { key: "insightful", emoji: "💡", label: "学到了" },
  { key: "funny", emoji: "😂", label: "好笑" },
] as const;

export type ReactionKey = (typeof REACTIONS)[number]["key"];
export const REACTION_KEYS = REACTIONS.map((r) => r.key) as [ReactionKey, ...ReactionKey[]];

/** The reaction for an emoji or key ("❤" without its variation selector counts as ❤️). */
export const reactionOf = (emojiOrKey: string) => {
  const v = emojiOrKey === "❤" ? "❤️" : emojiOrKey;
  return REACTIONS.find((r) => r.emoji === v || r.key === v) ?? null;
};
