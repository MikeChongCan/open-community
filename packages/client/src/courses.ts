import { i18n } from "@lingui/core";
import type { ContractRouterClient } from "@orpc/contract";
import type { Contract } from "@terminus/contract";
import { formatDate } from "./format";
import { translatedLabels } from "./labels";
import { zonedParts } from "./time-zone";

type CourseDetail = Awaited<ReturnType<ContractRouterClient<Contract>["courses"]["get"]>>;
export type CourseLock = NonNullable<CourseDetail["lock"]>;

/**
 * A course lock in the words members see (a RestrictedAction), in the active language: a title and the one line on
 * why or what next. Shared by web and mobile.
 */
export function courseLockText(lock: CourseLock): { title: string; reason: string } {
  switch (lock.kind) {
    case "private":
      return {
        title: i18n._(/* i18n */ { id: "Access required", comment: "Title of a locked private course" }),
        reason: i18n._(/* i18n */ { id: "This is a private course. You can start once an instructor or admin gives you access. Free preview lessons are open now." }),
      };
    // Neutral on purpose: the mobile apps show it too, and never offer a purchase (App Store 3.1.1).
    case "paid":
      return {
        title: i18n._(/* i18n */ { id: "Paid course" }),
        reason: i18n._(/* i18n */ { id: "This is a paid course. Sign in with the account that bought it to start. Free preview lessons are open now." }),
      };
    case "level":
      return {
        title: levelUnlock(lock.requiredLevel),
        reason: i18n._(/* i18n */ { id: "You're at level {level}. You level up when members like your posts and comments.", values: { level: lock.level } }),
      };
    case "time":
      return {
        title: i18n._(/* i18n */ { id: "Unlocks {days, plural, one {# day} other {# days}} after joining", values: { days: lock.requiredDays } }),
        reason: i18n._(/* i18n */ {
          id: "You joined {days, plural, one {# day} other {# days}} ago. {left, plural, one {# day} other {# days}} to go.",
          values: { days: lock.days, left: Math.max(0, lock.requiredDays - lock.days) },
        }),
      };
    case "drip":
      return lock.unlockAt
        ? {
            title: i18n._(/* i18n */ { id: "Unlocks on {date}", values: { date: formatDate(lock.unlockAt, { month: "long", day: "numeric" }) } }),
            reason: i18n._(/* i18n */ { id: "This section opens on schedule. We'll let you know when it does." }),
          }
        : {
            title: i18n._(/* i18n */ { id: "Unlocks {days, plural, one {# day} other {# days}} after you start", values: { days: lock.days ?? 0 } }),
            reason: i18n._(/* i18n */ { id: "This section opens step by step from the date you started." }),
          };
    case "sequential":
      return {
        title: i18n._(/* i18n */ { id: "Finish the previous lesson first" }),
        reason: i18n._(/* i18n */ { id: 'This course goes in order. It unlocks after you finish "{lesson}".', values: { lesson: lock.lessonTitle } }),
      };
    case "quiz":
      return {
        title: i18n._(/* i18n */ { id: "Pass the quiz first" }),
        reason: i18n._(/* i18n */ { id: 'Pass the quiz in "{lesson}" to unlock the lessons after it.', values: { lesson: lock.lessonTitle } }),
      };
  }
}

const levelUnlock = (level: number) => i18n._(/* i18n */ { id: "Unlocks at level {level}", values: { level } });

export const SUBMISSION_STATUS_LABELS = translatedLabels({
  missing: /* i18n */ { id: "Not submitted", comment: "Assignment status" },
  draft: /* i18n */ { id: "Draft", comment: "Assignment status" },
  submitted: /* i18n */ { id: "Submitted", comment: "Assignment status" },
  reviewed: /* i18n */ { id: "Reviewed", comment: "Assignment status: the instructor reviewed it" },
});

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
  const issued = zonedParts(cert.issuedAt);
  add.searchParams.set("issueYear", String(issued.year));
  add.searchParams.set("issueMonth", String(issued.month));
  add.searchParams.set("certUrl", url);
  add.searchParams.set("certId", cert.code);
  return { addToProfile: add.toString(), share: `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}` };
}

export const COURSE_ROLE_LABELS = translatedLabels({
  instructor: /* i18n */ { id: "Instructor", comment: "Course role" },
  ta: /* i18n */ { id: "TA", comment: "Course role: teaching assistant" },
  student: /* i18n */ { id: "Student", comment: "Course role" },
});

export const COURSE_ACCESS_LABELS = translatedLabels({
  open: /* i18n */ { id: "Open: all members", comment: "Course access option" },
  private: /* i18n */ { id: "Private: granted manually or through access groups", comment: "Course access option" },
  level: /* i18n */ { id: "Unlocks by level", comment: "Course access option" },
  time: /* i18n */ { id: "After N days in the community", comment: "Course access option" },
  paid: /* i18n */ { id: "Paid: buy to learn (sold on the web only)", comment: "Course access option" },
});
