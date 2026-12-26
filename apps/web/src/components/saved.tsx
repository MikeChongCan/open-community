import { useLingui } from "@lingui/react/macro";
import { Bookmark, BookmarkCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSetSaved, type SavedKind } from "@/lib/toggles";

export type { SavedKind };

/** Whether a thing is saved, and the press that changes it (shown at once). */
export function useSaved(kind: SavedKind, id: string, bookmarked: boolean) {
  const set = useSetSaved(kind, id);
  return { on: bookmarked, toggle: () => void set(!bookmarked) };
}

export function SaveButton({ kind, id, bookmarked }: { kind: SavedKind; id: string; bookmarked: boolean }) {
  const saved = useSaved(kind, id, bookmarked);
  const { t } = useLingui();
  return (
    <Button variant="ghost" size="icon" aria-label={saved.on ? t`Unsave` : t({ message: "Save", context: "bookmark" })} aria-pressed={saved.on} onClick={saved.toggle}>
      {saved.on ? <BookmarkCheck className="text-primary" /> : <Bookmark />}
    </Button>
  );
}
