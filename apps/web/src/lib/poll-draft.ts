import { fromLocalInput } from "@/lib/posts";

/** A poll as the composer holds it: maybe not finished. */
export type PollDraft = { question: string; options: string[]; closesAt: string; membersSeeResults: boolean };

export const emptyPoll = (): PollDraft => ({ question: "", options: ["", ""], closesAt: "", membersSeeResults: true });

/** The draft as the API takes it, or null while incomplete. */
export function pollInput(d: PollDraft) {
  const options = d.options.map((o) => o.trim()).filter(Boolean);
  if (!d.question.trim() || options.length < 2) return null;
  return { question: d.question.trim(), options, closesAt: d.closesAt ? fromLocalInput(d.closesAt) : null, membersSeeResults: d.membersSeeResults };
}
