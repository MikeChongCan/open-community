import type { ContractRouterClient } from "@orpc/contract";
import type { Contract } from "@terminus/contract";

type CourseDetail = Awaited<ReturnType<ContractRouterClient<Contract>["courses"]["get"]>>;
export type CourseLock = NonNullable<CourseDetail["lock"]>;

const date = (d: Date) => d.toLocaleDateString("zh-CN", { month: "long", day: "numeric" });

/**
 * A course lock in the words members see (a RestrictedAction): a title and the one line on why or what next.
 * Shared by web and mobile.
 */
export function courseLockText(lock: CourseLock): { title: string; reason: string } {
  switch (lock.kind) {
    case "private":
      return { title: "这门课程需要开通", reason: "这是私密课程，讲师或管理员为你开通后就能学习。可以先看免费试看课时。" };
    case "level":
      return { title: `第 ${lock.requiredLevel} 级解锁`, reason: `你现在是第 ${lock.level} 级。成员给你的帖子和评论点赞可以升级。` };
    case "time":
      return { title: `入群 ${lock.requiredDays} 天后解锁`, reason: `你已入群 ${lock.days} 天，还差 ${Math.max(0, lock.requiredDays - lock.days)} 天。` };
    case "drip":
      return lock.unlockAt
        ? { title: `${date(lock.unlockAt)} 解锁`, reason: "这一章按计划开放，到时会通知你。" }
        : { title: `开始学习 ${lock.days ?? 0} 天后解锁`, reason: "这一章按你开始学习的日期逐步开放。" };
    case "sequential":
      return { title: "先完成上一课", reason: `这门课程按顺序学习，完成「${lock.lessonTitle}」后解锁。` };
    case "quiz":
      return { title: "先通过测验", reason: `通过「${lock.lessonTitle}」里的测验后解锁后面的课时。` };
  }
}

export const SUBMISSION_STATUS_LABELS = { missing: "未提交", draft: "草稿", submitted: "已提交", reviewed: "已批阅" } as const;

/** The certificate's public verification page. */
export const certificateUrl = (origin: string, code: string) => `${origin.replace(/\/$/, "")}/certificates/${code}`;

/**
 * LinkedIn links for a certificate: add it to the profile's "Licenses & certifications" (prefilled), or share the
 * verification page in a post.
 */
export function linkedInLinks(cert: { code: string; courseName: string; communityName: string; issuedAt: Date }, url: string) {
  const add = new URL("https://www.linkedin.com/profile/add");
  add.searchParams.set("startTask", "CERTIFICATION_NAME");
  add.searchParams.set("name", cert.courseName);
  add.searchParams.set("organizationName", cert.communityName);
  add.searchParams.set("issueYear", String(cert.issuedAt.getFullYear()));
  add.searchParams.set("issueMonth", String(cert.issuedAt.getMonth() + 1));
  add.searchParams.set("certUrl", url);
  add.searchParams.set("certId", cert.code);
  return { addToProfile: add.toString(), share: `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}` };
}

export const COURSE_ROLE_LABELS = { instructor: "讲师", ta: "助教", student: "学员" } as const;
export const COURSE_ACCESS_LABELS = { open: "开放：所有成员", private: "私密：手动开通或访问组", level: "按等级解锁", time: "入群满 N 天" } as const;
