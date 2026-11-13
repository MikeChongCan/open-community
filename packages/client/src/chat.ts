/** Why a DM cannot be sent (contract `DmRestriction`), in the words members see. Shared by web and mobile. */
export const DM_RESTRICTION_TEXT = {
  blocked_by_you: "你已屏蔽对方，无法发送消息",
  blocked_you: "对方暂不接收你的私信",
  dms_off: "你已关闭私信，只能和管理员、版主对话",
  their_dms_off: "对方已关闭私信",
  community_dms_off: "社区已关闭成员之间的私信，可以联系管理员或版主",
  dms_disabled: "管理员已关闭你的私信功能，可以联系管理员或版主",
  agent_not_invited: "对方只接收自己主动联系过的 Agent",
  too_new: "新成员入群满一段时间后才能给其他成员发私信",
  chat_disabled: "管理员已限制你在聊天空间发言",
  recipient_unclaimed: "对方还没有认领账号，暂时无法接收私信",
  level_too_low: "达到更高等级后解锁，成员给你的帖子和评论点赞可以升级",
} as const;

export type DmRestrictionCode = keyof typeof DM_RESTRICTION_TEXT;
