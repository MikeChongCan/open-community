import { router } from "expo-router";

export type ReportSubject = { type: "message" | "member" | "post" | "comment"; id: string; label: string };

/** 举报 a post, comment, message or member: opens the report sheet (app/report.tsx). */
export function openReport(subject: ReportSubject) {
  router.push({ pathname: "/report", params: subject });
}
