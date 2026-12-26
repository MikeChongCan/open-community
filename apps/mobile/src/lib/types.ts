import type { Client } from "@terminus/client";

/** Shapes of what the API returns, named as on the web (apps/web/src/lib). */
export type Me = Awaited<ReturnType<Client["me"]["get"]>>;
export type Post = Awaited<ReturnType<Client["posts"]["get"]>>;
export type SpaceDetail = Awaited<ReturnType<Client["spaces"]["get"]>>;
export type SpaceSummary = Awaited<ReturnType<Client["spaces"]["list"]>>["spaces"][number];
export type Topic = Awaited<ReturnType<Client["topics"]["list"]>>["items"][number];
export type Comment = Awaited<ReturnType<Client["comments"]["create"]>>;
export type Conversation = Awaited<ReturnType<Client["chat"]["get"]>>;
export type ChatMessage = Awaited<ReturnType<Client["chat"]["send"]>>;
export type ChatThread = Awaited<ReturnType<Client["chat"]["threads"]>>["items"][number];
export type MemberProfile = Awaited<ReturnType<Client["members"]["profile"]>>;
export type ProfileField = Awaited<ReturnType<Client["profileFields"]["list"]>>["items"][number];
export type FieldValue = MemberProfile["fields"][number]["value"];
export type Notification = Awaited<ReturnType<Client["notifications"]["list"]>>["items"][number];
export type SearchHit = Awaited<ReturnType<Client["search"]["query"]>>["groups"][number]["items"][number];
export type LessonDetail = Awaited<ReturnType<Client["courses"]["lesson"]>>;
export type LessonBlock = NonNullable<LessonDetail["blocks"]>[number];
export type QuizBlock = Extract<LessonBlock, { type: "quiz" }>;
export type AssignmentBlock = Extract<LessonBlock, { type: "assignment" }>;
export type QuizState = LessonDetail["quizzes"][number];
export type QuizAttemptResult = Awaited<ReturnType<Client["courseOps"]["attemptQuiz"]>>;
export type Submission = Awaited<ReturnType<Client["courseOps"]["assignment"]>>["submissions"][number];
export type RunDetail = Awaited<ReturnType<Client["courseRuns"]["get"]>>;
export type RunSummary = Awaited<ReturnType<Client["courseRuns"]["list"]>>["items"][number];
export type EventSummary = Awaited<ReturnType<Client["events"]["list"]>>["items"][number];
export type SavedItem = Awaited<ReturnType<Client["bookmarks"]["list"]>>["items"][number];
export type SavedKind = SavedItem["kind"];
