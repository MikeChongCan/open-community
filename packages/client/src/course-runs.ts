import { i18n } from "@lingui/core";
import { formatDate } from "./format";
import { translatedLabels } from "./labels";

/** Course runs (cohorts) in the words members see, translated when read. Shared by web and mobile. */

export const ADMISSION_LABELS = translatedLabels({
  open: /* i18n */ { id: "Open enrollment", comment: "How people join a cohort" },
  application: /* i18n */ { id: "By application", comment: "How people join a cohort" },
  invite: /* i18n */ { id: "Invite only (company / private cohort)", comment: "How people join a cohort" },
});
export const PHASE_LABELS = translatedLabels({
  upcoming: /* i18n */ { id: "Starting soon", comment: "Cohort phase" },
  active: /* i18n */ { id: "In progress", comment: "Cohort phase" },
  ended: /* i18n */ { id: "Ended", comment: "Cohort phase" },
});
export const RUN_STATUS_LABELS = translatedLabels({
  applied: /* i18n */ { id: "Pending review", comment: "A member's status in a cohort" },
  waitlisted: /* i18n */ { id: "Waitlisted", comment: "A member's status in a cohort" },
  enrolled: /* i18n */ { id: "Enrolled", comment: "A member's status in a cohort" },
  rejected: /* i18n */ { id: "Not accepted", comment: "A member's status in a cohort" },
  removed: /* i18n */ { id: "Removed", comment: "A member's status in a cohort" },
  withdrawn: /* i18n */ { id: "Withdrawn", comment: "A member's status in a cohort" },
});
export const RUN_SOURCE_LABELS = translatedLabels({
  self: /* i18n */ { id: "Signed up", comment: "How a member got into a cohort" },
  manual: /* i18n */ { id: "Added by instructor", comment: "How a member got into a cohort" },
  application: /* i18n */ { id: "Applied", comment: "How a member got into a cohort" },
  seat: /* i18n */ { id: "Company seat", comment: "How a member got into a cohort" },
  waitlist: /* i18n */ { id: "From the waitlist", comment: "How a member got into a cohort" },
});
export const FORM_LABELS = translatedLabels({
  goals: /* i18n */ { id: "Course goals", comment: "Cohort form" },
  midpoint: /* i18n */ { id: "Midpoint reflection", comment: "Cohort form" },
  final: /* i18n */ { id: "Final summary", comment: "Cohort form" },
  survey: /* i18n */ { id: "Final survey", comment: "Cohort form" },
});

const md = (d: Date) => formatDate(d, { month: "short", day: "numeric" });
/** "Oct 20 – Nov 17" */
export const runDates = (r: { startsAt: Date; endsAt: Date }) => `${md(r.startsAt)} – ${md(new Date(r.endsAt.getTime() - 1))}`;
export const weekDates = (w: { startsAt: Date; endsAt: Date }) => `${md(w.startsAt)} – ${md(new Date(w.endsAt.getTime() - 86_400_000))}`;

/** "3 seats left", "Full · 3 on the waitlist" */
export function seatsText(r: { capacity: number | null; enrolledCount: number; waitlistCount: number; full: boolean }) {
  const base =
    r.capacity === null
      ? i18n._(/* i18n */ { id: "{count, plural, one {# student} other {# students}}", values: { count: r.enrolledCount } })
      : r.full
        ? i18n._(/* i18n */ { id: "Full", comment: "A cohort with no seats left" })
        : i18n._(/* i18n */ { id: "{count, plural, one {# seat left} other {# seats left}}", values: { count: r.capacity - r.enrolledCount } });
  if (!r.waitlistCount) return base;
  return `${base} · ${i18n._(/* i18n */ { id: "{count, plural, one {# on the waitlist} other {# on the waitlist}}", values: { count: r.waitlistCount } })}`;
}
