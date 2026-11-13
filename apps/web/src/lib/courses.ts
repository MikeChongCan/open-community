import type { Client } from "@terminus/client";

export type CourseDetail = Awaited<ReturnType<Client["courses"]["get"]>>;
export type CourseCard = Awaited<ReturnType<Client["courses"]["list"]>>["items"][number];
export type LessonDetail = Awaited<ReturnType<Client["courses"]["lesson"]>>;
export type LessonSummary = CourseDetail["sections"][number]["lessons"][number];
export type LessonBlock = NonNullable<LessonDetail["blocks"]>[number];
export type LessonResource = NonNullable<LessonDetail["resources"]>[number];
export type CourseSettings = CourseDetail["settings"];

/** 18:42, or 1:02:05. */
export function formatDuration(seconds: number | null | undefined) {
  if (!seconds) return null;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** Parses "18:42", "1:02:05" or a plain number of minutes into seconds; null when empty or not a time. */
export function parseDuration(text: string): number | null | undefined {
  const t = text.trim();
  if (!t) return null;
  if (/^\d+$/.test(t)) return Number(t) * 60;
  const parts = t.split(":");
  if (parts.length > 3 || parts.some((x) => !/^\d{1,2}$|^\d+$/.test(x))) return undefined;
  return parts.map(Number).reduce((total, n) => total * 60 + n, 0);
}

/** An iframe URL for YouTube, Vimeo and Bilibili links; null for anything else (played as a file). */
export function videoEmbedUrl(url: string) {
  try {
    const u = new URL(url);
    if (u.hostname.endsWith("youtube.com") && u.searchParams.get("v")) return `https://www.youtube.com/embed/${u.searchParams.get("v")}`;
    if (u.hostname === "youtu.be") return `https://www.youtube.com/embed${u.pathname}`;
    if (u.hostname.endsWith("vimeo.com") && /^\/\d+/.test(u.pathname)) return `https://player.vimeo.com/video${u.pathname}`;
    const bv = u.hostname.endsWith("bilibili.com") ? u.pathname.match(/\/video\/(BV\w+)/)?.[1] : undefined;
    if (bv) return `https://player.bilibili.com/player.html?bvid=${bv}`;
  } catch {
    return null;
  }
  return null;
}

export const SECTION_DRIP_LABELS = { none: "不滴灌", days: "开始后第 N 天", date: "固定日期" } as const;

export type QuizState = LessonDetail["quizzes"][number];
export type QuizAttemptResult = Awaited<ReturnType<Client["courseOps"]["attemptQuiz"]>>;
export type AssignmentView = Awaited<ReturnType<Client["courseOps"]["assignment"]>>;
export type Submission = AssignmentView["submissions"][number];
export type ProgressReport = Awaited<ReturnType<Client["courseOps"]["progress"]>>;
export type CourseNudge = Awaited<ReturnType<Client["courseOps"]["nudges"]>>["items"][number];
export type QuizBlock = Extract<LessonBlock, { type: "quiz" }>;
export type AssignmentBlock = Extract<LessonBlock, { type: "assignment" }>;

/** Saves a CSV string as a file (the progress export). */
export function downloadCsv(filename: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
