import { i18n } from "@lingui/core";
import type { ContractRouterClient } from "@orpc/contract";
import type { Contract } from "@terminus/contract";
import { translatedLabels } from "./labels";

type SpaceDetail = Awaited<ReturnType<ContractRouterClient<Contract>["spaces"]["get"]>>;
type PostSort = SpaceDetail["postSettings"]["defaultSort"];

/** Post sorts in a space (translated when read). Shared by web and mobile. */
export const POST_SORTS: Record<PostSort, string> = translatedLabels({
  latest: /* i18n */ { id: "Latest", comment: "Sort order" },
  oldest: /* i18n */ { id: "Oldest", comment: "Sort order" },
  popular: /* i18n */ { id: "Popular (most comments)", comment: "Sort order" },
  likes: /* i18n */ { id: "Most liked", comment: "Sort order" },
  activity: /* i18n */ { id: "Recent activity", comment: "Sort order" },
  alphabetical: /* i18n */ { id: "By title (A–Z)", comment: "Sort order" },
  top_7d: /* i18n */ { id: "Top (7 days)", comment: "Sort order" },
  top_30d: /* i18n */ { id: "Top (30 days)", comment: "Sort order" },
});

export const COMMENT_SORTS = translatedLabels({
  oldest: /* i18n */ { id: "Oldest", comment: "Sort order" },
  latest: /* i18n */ { id: "Latest", comment: "Sort order" },
});

/** Reasons a member can give when reporting a post, comment, message or member. */
export const REPORT_REASONS = translatedLabels({
  harassment: /* i18n */ { id: "Harassment", comment: "Report reason" },
  spam: /* i18n */ { id: "Spam", comment: "Report reason" },
  guidelines: /* i18n */ { id: "Breaks community guidelines", comment: "Report reason" },
  other: /* i18n */ { id: "Other", comment: "Report reason" },
});
export type ReportReason = keyof typeof REPORT_REASONS;

/** Why a post or comment waits for review. */
export const REVIEW_REASONS = translatedLabels({
  first_post: /* i18n */ { id: "New member's first post", comment: "Why a post waits for review" },
  flagged_member: /* i18n */ { id: "Flagged member", comment: "Why a post waits for review" },
  keyword: /* i18n */ { id: "Matched a sensitive word", comment: "Why a post waits for review" },
  agent_approval: /* i18n */ { id: "Agent needs approval", comment: "Why a post waits for review" },
});

/** "Unlocks at level 3" (design system §5.1: the reason written next to the disabled action). */
export const levelUnlockText = (level: number) => i18n._(/* i18n */ { id: "Unlocks at level {level}", values: { level } });

/** Default level names: the server's (Chinese before the English source, English now) mean "no name of its own". */
/** "Level 3", or "Level 3 · Active member" when an admin renamed it. */
export const levelTitle = (l: { level: number; name: string; renamed: boolean }) =>
  l.renamed
    ? i18n._(/* i18n */ { id: "Level {level} · {name}", comment: "A level and the name an admin gave it", values: { level: l.level, name: l.name } })
    : i18n._(/* i18n */ { id: "Level {level}", values: { level: l.level } });

type Post = Awaited<ReturnType<ContractRouterClient<Contract>["posts"]["get"]>>;

/**
 * What a post shows this viewer, for a card, a rail or a list: null means "leave it out", never "none". The server does
 * not send a hidden author or hidden likes; read them through here so no screen turns a missing value into a false "0".
 * `membersSee`: whether members see it too. When not, say so next to it (to a moderator, or the post's own author).
 */
export function visibleMeta(post: Pick<Post, "author" | "authorHidden" | "status" | "publishedAt" | "likeCount" | "likesHidden" | "commentCount" | "commentsHidden" | "canModerate">) {
  return {
    author: post.author,
    /** The setting hides the author and the time together. A scheduled post's time is said by its tag, in full. */
    date: post.author && post.status !== "scheduled" ? post.publishedAt : null,
    likes: post.likeCount,
    comments: post.commentsHidden && !post.canModerate ? null : post.commentCount,
    membersSee: { author: !post.authorHidden, likes: !post.likesHidden },
  };
}
