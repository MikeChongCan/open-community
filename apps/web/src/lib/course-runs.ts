import type { Client } from "@terminus/client";

export type RunSummary = Awaited<ReturnType<Client["courseRuns"]["list"]>>["items"][number];
export type RunDetail = Awaited<ReturnType<Client["courseRuns"]["get"]>>;
export type RunWeek = RunDetail["weeks"][number];
export type RunEvent = RunWeek["events"][number];
export type RunForm = RunDetail["forms"][number];
export type RunMember = Awaited<ReturnType<Client["courseRuns"]["members"]>>["items"][number];
export type RunResponses = Awaited<ReturnType<Client["courseRuns"]["responses"]>>;

export { ADMISSION_LABELS, FORM_LABELS, PHASE_LABELS, RUN_SOURCE_LABELS, RUN_STATUS_LABELS, runDates, seatsText, weekDates } from "@terminus/client";

/**
 * Seats from a pasted list or a CSV file: one person per line, "email" or "name,email" (either order) or
 * "name <email>"; a header row (in English or Chinese) and blank lines are skipped.
 */
export function parseSeats(text: string) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^(e-?mail|邮箱)\b/i.test(line))
    .map((line) => {
      const angle = line.match(/^(.*)<([^>]+)>$/);
      if (angle) return { email: angle[2]!.trim(), name: angle[1]!.trim() || null };
      const cells = line.split(/[,，;\t]/).map((c) => c.trim().replace(/^"|"$/g, ""));
      const email = cells.find((c) => c.includes("@")) ?? cells[0]!;
      const name = cells.find((c) => c && c !== email) ?? null;
      return { email, name };
    });
}
