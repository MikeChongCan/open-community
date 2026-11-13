/** `text` cut into runs, marking those that match the query or any of its words (case-insensitive), for search results. */
export function highlightParts(text: string, q: string): { text: string; hit: boolean }[] {
  const terms = [...new Set([q.trim(), ...q.trim().split(/\s+/)].filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!text || terms.length === 0) return [{ text, hit: false }];
  const pattern = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return text
    .split(pattern)
    .map((part, i) => ({ text: part, hit: i % 2 === 1 }))
    .filter((part) => part.text);
}
