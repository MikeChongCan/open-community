import { useEffect } from "react";

/** Sets the tab title while the page is open (the API already served it for crawlers); restores the previous one after. */
export function useDocumentTitle(title: string | null | undefined) {
  useEffect(() => {
    if (!title) return;
    const previous = document.title;
    document.title = title;
    return () => {
      document.title = previous;
    };
  }, [title]);
}
