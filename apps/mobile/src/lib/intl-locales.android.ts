/**
 * Hermes on Android does not know the region-only tags "zh-CN" / "zh-TW": dates and numbers silently fall back to the
 * device locale ("October 26", "10:01 AM") instead of the Chinese month-day format and 24-hour clock. The script-qualified tags it does know give
 * the same zh-CN output, so every Intl call made with the app's language tags is mapped to them. Import this first.
 */
const TAGS: Record<string, string> = { "zh-CN": "zh-Hans-CN", "zh-TW": "zh-Hant-TW" };
const fix = (l: unknown): unknown => (typeof l === "string" ? (TAGS[l] ?? l) : Array.isArray(l) ? l.map(fix) : l);

type Method = (this: unknown, locales?: unknown, options?: unknown) => string;
const wrap = (proto: object, name: string) => {
  const original = (proto as Record<string, Method>)[name];
  (proto as Record<string, Method>)[name] = function (this: unknown, locales?: unknown, options?: unknown) {
    return original.call(this, fix(locales), options);
  };
};
for (const name of ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"]) wrap(Date.prototype, name);
wrap(Number.prototype, "toLocaleString");

const wrapCtor = <K extends "DateTimeFormat" | "NumberFormat">(key: K) => {
  const Original = Intl[key] as unknown as { new (l?: unknown, o?: unknown): unknown; supportedLocalesOf: unknown };
  function Patched(locales?: unknown, options?: unknown) {
    return new Original(fix(locales), options);
  }
  Patched.prototype = (Original as unknown as { prototype: object }).prototype;
  Patched.supportedLocalesOf = Original.supportedLocalesOf;
  (Intl as unknown as Record<string, unknown>)[key] = Patched;
};
wrapCtor("DateTimeFormat");
wrapCtor("NumberFormat");
