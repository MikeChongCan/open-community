import { useHeaderHeight } from "expo-router/react-navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Keyboard, KeyboardAvoidingView, View, type ScrollViewInstance, type TextInputInstance, type ViewInstance } from "react-native";
import type { Comment } from "@/lib/types";
import { useCommentDraft } from "@/components/comment-hooks";

/**
 * Talking on a screen with a comment bar (post, event, lesson): where Reply and Comment lead, and what scrolls into
 * sight. `highlightId` is the comment a link points at; `write` opens with the field ready, `atComments` at the
 * comments without it. What you send here is marked and brought into sight in its turn.
 */
export function useDiscussion(postId: string, { highlightId, write, atComments }: { highlightId?: string; write?: boolean; atComments?: boolean } = {}) {
  const scrollRef = useRef<ScrollViewInstance>(null);
  const contentRef = useRef<ViewInstance>(null!);
  const sectionRef = useRef<ViewInstance | null>(null);
  const inputRef = useRef<TextInputInstance>(null);
  const { setReplyTo } = useCommentDraft(postId);
  /** The person asked to write: the field shows and takes the keyboard. */
  const [writing, setWriting] = useState(!!write);
  const [sent, setSent] = useState<string>();
  // What is being brought into sight; content above it (pictures) can still move it until the person scrolls.
  const target = useRef<ViewInstance | null>(null);
  // A highlighted comment is brought into sight once: its ref is handed over again at every render, and that must
  // not pull back a person who has scrolled away.
  const revealed = useRef<ViewInstance | null>(null);

  const scrollTo = (view: ViewInstance) =>
    requestAnimationFrame(() => {
      if (contentRef.current) view.measureLayout(contentRef.current, (_x, y) => scrollRef.current?.scrollTo({ y: Math.max(0, y - 96), animated: true }));
    });
  const bring = (view: ViewInstance) => scrollTo((target.current = view));
  const reveal = (view: ViewInstance | null) => {
    if (!view || view === revealed.current) return;
    revealed.current = view;
    bring(view);
  };
  // The keyboard makes room to scroll further: what was to be seen may only now get there.
  useEffect(() => {
    const sub = Keyboard.addListener("keyboardDidShow", () => {
      if (target.current) scrollTo(target.current);
    });
    return () => sub.remove();
  }, []);
  const compose = () => {
    setWriting(true);
    inputRef.current?.focus();
  };
  return {
    writing,
    inputRef,
    /** The comment to mark: the one just sent, else the one a link points at. */
    marked: sent ?? highlightId,
    /** For the comment bar. */
    onSent: setSent,
    /** For the highlighted comment's view. */
    reveal,
    /** For the view around the comments. */
    section: (view: ViewInstance | null) => {
      sectionRef.current = view;
      if (view && (write || atComments) && !highlightId && !target.current) reveal(view);
    },
    compose,
    /** `row` is the comment being answered: it stays in sight above the keyboard. */
    reply: (comment: Comment, row?: ViewInstance | null) => {
      setReplyTo(comment);
      if (row) bring(row);
      compose();
    },
    /** The post's Comment button: go to the comments and start writing. */
    showComments: () => {
      if (sectionRef.current) bring(sectionRef.current);
      compose();
    },
    scroll: {
      ref: scrollRef,
      innerViewRef: contentRef,
      onContentSizeChange: () => {
        if (target.current) scrollTo(target.current);
      },
      onScrollBeginDrag: () => {
        target.current = null;
      },
    },
  };
}

/**
 * The screen around a comment bar: Android's docked bar rides above the keyboard here (on iOS the bar floats over the
 * keyboard by itself).
 */
export function DiscussionFrame({ children }: { children: ReactNode }) {
  const headerHeight = useHeaderHeight();
  if (process.env.EXPO_OS !== "android") return <View style={{ flex: 1 }}>{children}</View>;
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={headerHeight}>
      {children}
    </KeyboardAvoidingView>
  );
}
