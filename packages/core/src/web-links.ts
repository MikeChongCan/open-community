/** Resolve a same-origin app path for email, where relative links have no useful base. */
export function absoluteWebLink(webUrl: string | undefined, path: string): string | undefined {
  if (!webUrl || !path.startsWith("/") || path.startsWith("//") || /[\\\u0000-\u001f\u007f-\u009f]/.test(path)) return undefined;
  try {
    const base = new URL(webUrl);
    if ((base.protocol !== "http:" && base.protocol !== "https:") || base.username || base.password) return undefined;
    return new URL(`${base.pathname.replace(/\/+$/, "")}${path}`, base.origin).href;
  } catch {
    return undefined;
  }
}
