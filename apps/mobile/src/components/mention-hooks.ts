import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { NativeSyntheticEvent, TextInputSelectionChangeEventData } from "react-native";
import { textToDoc, type MentionPick } from "@terminus/client";
import { orpc } from "@/lib/api";
import { insertMention, mentionTokenAt } from "@/components/mention-text";

type Range = { start: number; end: number };

/**
 * @mention suggestions for a plain-text field: the "@word" at the cursor (not only at the end) searches the directory
 * (claimed members and agents only). Picking one writes "@handle " in its place, moves the cursor after it and
 * remembers the person, so sending turns exactly those handles into mention nodes. `initial` carries the people a
 * document already mentions when it is edited. Spread `inputProps` on the TextInput.
 */
export function useMentions(text: string, setText: (v: string) => void, initial: MentionPick[] = []) {
  const [picked, setPicked] = useState<MentionPick[]>([]);
  const [selection, setSelection] = useState<Range | null>(null);
  // After a pick the cursor is placed by a controlled `selection` until the field reports it.
  const [forced, setForced] = useState<Range | undefined>();
  // Until the field reports a cursor (or when it is a range) the end of the text stands in for it.
  const cursor = selection ? (selection.start === selection.end ? selection.start : -1) : text.length;
  const token = cursor < 0 ? null : mentionTokenAt(text, cursor);
  const query = token?.query ?? null;
  const suggestions = useMentionSearch(query);
  useEffect(() => {
    if (!text) setPicked([]);
  }, [text]);
  return {
    active: query !== null,
    suggestions,
    pick: (actor: { id: string; handle: string }) => {
      if (!token) return;
      const next = insertMention(text, token, actor.handle);
      setText(next.text);
      setForced({ start: next.cursor, end: next.cursor });
      setSelection({ start: next.cursor, end: next.cursor });
      setPicked((p) => (p.some((x) => x.id === actor.id) ? p : [...p, { id: actor.id, label: actor.handle }]));
    },
    // People the document already mentioned stay mentions while their "@handle" is still in the text.
    toDoc: (body: string) => textToDoc(body, [...initial, ...picked.filter((p) => !initial.some((i) => i.id === p.id))]),
    reset: () => setPicked([]),
    inputProps: {
      selection: forced,
      onSelectionChange: (e: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => {
        setSelection(e.nativeEvent.selection);
        setForced(undefined);
      },
    },
  };
}

export type Mentions = ReturnType<typeof useMentions>;

/** The people to suggest for what was typed after "@" (claimed members and agents); none while `query` is null. */
export function useMentionSearch(query: string | null) {
  const found = useQuery({
    ...orpc.directory.list.queryOptions({ input: { q: query?.trim() || undefined, limit: 8, claimedOnly: "true" } }),
    enabled: query !== null,
    placeholderData: (prev) => prev,
  });
  return query === null ? [] : (found.data?.items.map((m) => m.actor) ?? []);
}

export type MentionActor = ReturnType<typeof useMentionSearch>[number];
/** What the @ suggestion list needs: whether "@word" is being typed, who matches, and what picking one does. */
export type MentionSuggestions = { active: boolean; suggestions: MentionActor[]; pick: (actor: MentionActor) => void };
