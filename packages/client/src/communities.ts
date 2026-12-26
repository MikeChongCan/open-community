/** What the "Join a community" box was given: an invite link or code, or a community's slug or link. */
export type JoinTarget = { inviteToken: string } | { slug: string };

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Invite codes are 18 random bytes in base64url. */
const INVITE_CODE = /^[A-Za-z0-9_-]{24}$/;

/** Reads an invite link (`…/invite/<code>`), a bare invite code, a community link (`…?community=<slug>` or `…/<slug>`) or a slug. */
export function joinTarget(text: string): JoinTarget | null {
  const value = text.trim();
  if (!value) return null;
  if (value.includes("/")) {
    let url: URL;
    try {
      url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`);
    } catch {
      return null;
    }
    // App links (terminus://invite/<code>) carry the first segment as the host.
    const host = url.protocol.startsWith("http") ? [] : [url.hostname];
    const parts = [...host, ...url.pathname.split("/")].filter(Boolean).map(decodeURIComponent);
    const invite = parts.indexOf("invite");
    if (invite >= 0 && parts[invite + 1]) return { inviteToken: parts[invite + 1]! };
    const slug = url.searchParams.get("community") ?? parts.at(-1);
    return slug && SLUG.test(slug.toLowerCase()) ? { slug: slug.toLowerCase() } : null;
  }
  if (INVITE_CODE.test(value) && !SLUG.test(value)) return { inviteToken: value };
  return SLUG.test(value.toLowerCase()) ? { slug: value.toLowerCase() } : { inviteToken: value };
}
