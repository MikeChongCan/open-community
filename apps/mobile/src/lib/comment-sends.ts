import { MAX_ATTEMPTS, withAttempt, type Attempt, type Doc, type MentionPick } from "@terminus/client";
import type { DraftStore } from "./drafts";
import { createOutbox, type Queued } from "./outbox";
import { attemptsOf, type Tried } from "./stored-attempts";

/**
 * A comment from the field to the server. Sending clears the field and puts the comment in the post's outbox; one that
 * fails comes back to the field, unless the person has written on: then it waits beside it. Pure: the store and the
 * call are passed in.
 */

/** `node` is the picture's own document node when it came with the comment, so its other attributes survive an edit. */
export type CommentPicture = { url: string; name: string; node?: unknown };

/** A comment not yet sent, per post: what was written, to whom, and with which pictures. */
export type CommentDraft = Tried & {
  text?: string;
  mentions?: MentionPick[];
  pictures?: CommentPicture[];
  replyTo?: { id: string; name: string };
  /** Why the send that brought it back failed. */
  error?: string;
};

/** `attempts` travel with the comment, its own last, so that back in the field it still knows what was sent before. */
export type OutgoingComment = Queued & { postId: string; parentId?: string; body: Doc; draft: CommentDraft; attempts?: Attempt[] };

export const commentDraftKey = (postId: string) => `comment:${postId}`;
export const commentOutboxKey = (postId: string) => `outbox:comment:${postId}`;

export const hasWords = (d: CommentDraft | undefined) => !!(d?.text || d?.pictures?.length || d?.replyTo);

/** A draft with nothing in it is no draft, apart from what it remembers of the sends. */
export const orNone = (d: CommentDraft | undefined): CommentDraft | undefined => (hasWords(d) ? d : attemptsOf(d).length ? { attempts: attemptsOf(d) } : undefined);

/** `latest`, after those of `earlier` it does not hold itself. */
const joined = (earlier: Attempt[], latest: Attempt[]) => [...earlier.filter((a) => !latest.some((b) => b.key === a.key)), ...latest].slice(-MAX_ATTEMPTS);

const contentOf = ({ parentId, body }: Pick<OutgoingComment, "parentId" | "body">) => ({ parentId, body });

export function createCommentSends(store: Pick<DraftStore, "own" | "flush">, newKey: () => string) {
  const outbox = createOutbox<OutgoingComment>(
    store,
    (o) => commentOutboxKey(o.postId),
    (own, item, error) => {
      let back = false;
      // One queued by an earlier version of the app holds no history.
      const sent = item.attempts ?? [{ key: item.id, content: JSON.stringify(contentOf(item)) }];
      own.set<CommentDraft>(commentDraftKey(item.postId), (current) => {
        if (hasWords(current)) {
          // It waits beside what is being written, which takes over what was sent before it.
          const attempts = joined(attemptsOf(current), sent.filter((a) => a.key !== item.id));
          return { ...current, attempts, attempt: undefined };
        }
        back = true;
        return { ...item.draft, attempts: joined(attemptsOf(current), sent), error: error.message };
      });
      return back;
    },
  );
  return {
    ...outbox,
    /** `draft` is what the field held; what was typed there since stays. */
    submit(comment: Pick<OutgoingComment, "postId" | "parentId" | "body" | "draft">, send: (item: OutgoingComment) => Promise<unknown>) {
      const own = store.own();
      const { attempt: _, attempts: __, error: ___, ...draft } = comment.draft;
      const key = commentDraftKey(comment.postId);
      const attempts = withAttempt(attemptsOf(own.get<CommentDraft>(key)), contentOf(comment), newKey);
      const { key: id } = attempts[attempts.length - 1]!;
      // The history leaves with the comment. Words typed since stay, without it.
      own.set<CommentDraft>(key, (current) =>
        current === comment.draft || attemptsOf(current).at(-1)?.key === id ? undefined : current && { ...current, attempts: undefined, attempt: undefined },
      );
      return outbox.add({ id, createdAt: Date.now(), postId: comment.postId, parentId: comment.parentId, body: comment.body, draft, attempts }, send);
    },
  };
}
