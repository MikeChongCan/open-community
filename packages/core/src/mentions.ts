import { and, eq, inArray, sql } from "drizzle-orm";
import { schema, type Conn } from "@terminus/db";

type RichText = typeof schema.posts.$inferSelect.body;
type Node = { type?: string; text?: string; content?: Node[]; attrs?: Record<string, unknown>; marks?: unknown };

/** `@handle` typed as text: at the start or after a non-word character (so emails are not mentions). */
const HANDLE = /(^|[^\p{L}\p{N}_@.])@([A-Za-z0-9_-]{1,40})/gu;
const GROUPS = new Set(["everyone", "all", "space"]);

/**
 * Turns `@handle` typed as plain text into mention nodes (`{ type: "mention", attrs: { id, label } }`) for active
 * members and agents of the community, so they are notified (and agents woken) like mentions picked in an editor.
 * The label is the handle, so the text reads as typed. Group mentions (@everyone, @all, @space) and unknown
 * handles stay text.
 */
export async function linkMentions(db: Conn, communityId: string, doc: RichText): Promise<RichText> {
  const handles = new Set<string>();
  const collect = (n: Node) => {
    if (n.type === "text" && n.text && !n.marks) for (const m of n.text.matchAll(HANDLE)) if (!GROUPS.has(m[2]!.toLowerCase())) handles.add(m[2]!.toLowerCase());
    n.content?.forEach(collect);
  };
  ((doc.content ?? []) as Node[]).forEach(collect);
  if (!handles.size) return doc;
  const found = await db
    .select({ id: schema.actors.id, handle: schema.actors.handle })
    .from(schema.actors)
    .where(and(eq(schema.actors.communityId, communityId), eq(schema.actors.status, "active"), inArray(sql`lower(${schema.actors.handle})`, [...handles])));
  if (!found.length) return doc;
  const byHandle = new Map(found.map((a) => [a.handle.toLowerCase(), a]));
  const split = (n: Node): Node[] => {
    if (n.type !== "text" || !n.text || n.marks) return [n.content ? { ...n, content: n.content.flatMap(split) } : n];
    const out: Node[] = [];
    let last = 0;
    for (const m of n.text.matchAll(HANDLE)) {
      const actor = byHandle.get(m[2]!.toLowerCase());
      if (!actor) continue;
      const at = m.index! + m[1]!.length;
      if (at > last) out.push({ type: "text", text: n.text.slice(last, at) });
      out.push({ type: "mention", attrs: { id: actor.id, label: actor.handle } });
      last = at + 1 + m[2]!.length;
    }
    if (last === 0) return [n];
    if (last < n.text.length) out.push({ type: "text", text: n.text.slice(last) });
    return out;
  };
  return { ...doc, content: ((doc.content ?? []) as Node[]).flatMap(split) } as RichText;
}
