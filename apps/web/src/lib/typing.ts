import { isEmptyDoc, type Doc } from "@terminus/client";

const TYPING_EVERY_MS = 3000;

/** Whether to tell the room "typing". The editor also reports changes with nothing written: on mount and after a send. */
export const shouldSendTyping = (doc: Doc, lastSentAt: number, now: number) => !isEmptyDoc(doc) && now - lastSentAt > TYPING_EVERY_MS;
