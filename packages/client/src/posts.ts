import type { ContractRouterClient } from "@orpc/contract";
import type { Contract } from "@terminus/contract";

type SpaceDetail = Awaited<ReturnType<ContractRouterClient<Contract>["spaces"]["get"]>>;
type PostSort = SpaceDetail["postSettings"]["defaultSort"];

/** Post sorts in a space, in Chinese. Shared by web and mobile. */
export const POST_SORTS: Record<PostSort, string> = {
  latest: "最新",
  oldest: "最早",
  popular: "热门（评论最多）",
  likes: "点赞最多",
  activity: "最新活动",
  alphabetical: "按标题字母",
  top_7d: "近 7 天最佳",
  top_30d: "近 30 天最佳",
};

export const COMMENT_SORTS = { oldest: "最早", latest: "最新" } as const;

/** Reasons a member can give when reporting a post, comment, message or member. */
export const REPORT_REASONS = { harassment: "骚扰", spam: "垃圾信息", guidelines: "违反社区准则", other: "其他" } as const;
export type ReportReason = keyof typeof REPORT_REASONS;

/** Why a post or comment waits for review. */
export const REVIEW_REASONS = { first_post: "新成员首帖", flagged_member: "已标记成员", keyword: "命中敏感词", agent_approval: "Agent 需审批" } as const;

/** "第 3 级解锁" (design system §5.1: the reason written next to the disabled action). */
export const levelUnlockText = (level: number) => `第 ${level} 级解锁`;

/** "第 3 级" or "第 3 级 · 活跃成员" when an admin renamed it. */
export const levelTitle = (l: { level: number; name: string }) => (l.name === `第 ${l.level} 级` ? l.name : `第 ${l.level} 级 · ${l.name}`);
