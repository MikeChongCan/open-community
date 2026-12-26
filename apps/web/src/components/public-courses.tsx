import { plural } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { BookOpen, Clock } from "lucide-react";
import { coursePrice, type PublicCourseCard } from "@/lib/commerce";
import { formatMinutes, totalMinutes } from "@/lib/duration";

/** "3 lessons" in the active language. */
export const lessonCount = (count: number) => plural(count, { one: "# lesson", other: "# lessons" });

/**
 * A course in the public catalog: cover, name, subtitle, lessons and length, and the price (or free). The cover carries the
 * title as its largest text, so the name below stays in the DOM for screen readers and search but is visually hidden.
 */
export function PublicCourseTile({ course: c }: { course: PublicCourseCard }) {
  const minutes = totalMinutes(c.totalDurationSeconds);
  return (
    <Link
      to="/learn/$slug"
      params={{ slug: c.slug }}
      className="group flex flex-col overflow-hidden rounded-xl border bg-card transition-colors hover:border-input focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
    >
      <div className="flex aspect-video items-center justify-center overflow-hidden bg-muted text-display">
        {c.coverUrl ? <img src={c.coverUrl} alt="" loading="lazy" className="size-full object-contain transition-transform group-hover:scale-[1.02]" /> : (c.emoji ?? "📘")}
      </div>
      <div className="relative flex flex-1 flex-col gap-2 p-5">
        {/* Visually hidden by clip-path (not overflow), so it stays readable to screen readers and search engines. */}
        <h3 className={c.coverUrl ? "absolute -m-px size-px whitespace-nowrap [clip-path:inset(50%)]" : "font-heading text-h2 font-semibold"}>{c.name}</h3>
        {(c.subtitle ?? c.description) && <p className="line-clamp-2 text-sm text-muted-foreground">{c.subtitle ?? c.description}</p>}
        <div className="mt-auto flex flex-wrap items-end justify-between gap-x-3 gap-y-1 pt-3">
          <p className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <BookOpen className="size-3.5 shrink-0" aria-hidden /> {lessonCount(c.lessonCount)}
            </span>
            {minutes && (
              <span className="inline-flex items-center gap-1">
                <Clock className="size-3.5 shrink-0" aria-hidden /> {formatMinutes(minutes)}
              </span>
            )}
          </p>
          <span className="ml-auto shrink-0 text-body font-semibold">
            {c.offer ? coursePrice(c.offer) : c.access === "paid" ? "" : <Trans context="price">Free</Trans>}
          </span>
        </div>
      </div>
    </Link>
  );
}

/** Responsive tile grid: one column on phones, two from sm, three from lg, four from xl (1280px) so four courses fill one row. */
export const courseGridClass = "grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4";

/** Course tiles in a responsive grid (one column on phones). */
export function PublicCourseGrid({ courses }: { courses: PublicCourseCard[] }) {
  return (
    <div className={courseGridClass}>
      {courses.map((c) => (
        <PublicCourseTile key={c.id} course={c} />
      ))}
    </div>
  );
}
