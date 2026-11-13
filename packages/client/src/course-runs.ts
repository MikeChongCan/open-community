/** Course runs (cohorts) in the words members see. Shared by web and mobile. */

export const ADMISSION_LABELS = { open: "开放报名", application: "申请制", invite: "仅限邀请（企业 / 私享班）" } as const;
export const PHASE_LABELS = { upcoming: "即将开课", active: "进行中", ended: "已结课" } as const;
export const RUN_STATUS_LABELS = { applied: "待审核", waitlisted: "候补中", enrolled: "已加入", rejected: "未通过", removed: "已移出", withdrawn: "已退出" } as const;
export const RUN_SOURCE_LABELS = { self: "自己报名", manual: "讲师添加", application: "申请加入", seat: "企业席位", waitlist: "候补转正" } as const;
export const FORM_LABELS = { goals: "开课目标", midpoint: "中期反思", final: "结课总结", survey: "结课问卷" } as const;

const md = (d: Date) => `${d.getMonth() + 1}月${d.getDate()}日`;
/** "10月20日 – 11月17日" */
export const runDates = (r: { startsAt: Date; endsAt: Date }) => `${md(r.startsAt)} – ${md(new Date(r.endsAt.getTime() - 1))}`;
export const weekDates = (w: { startsAt: Date; endsAt: Date }) => `${md(w.startsAt)} – ${md(new Date(w.endsAt.getTime() - 86_400_000))}`;

/** "12 / 30 人"、"已满 · 3 人候补" */
export function seatsText(r: { capacity: number | null; enrolledCount: number; waitlistCount: number; full: boolean }) {
  const base = r.capacity === null ? `${r.enrolledCount} 位学员` : r.full ? "名额已满" : `剩 ${r.capacity - r.enrolledCount} 个名额`;
  return `${base}${r.waitlistCount ? ` · ${r.waitlistCount} 人候补` : ""}`;
}
