/**
 * The part of jsdom the landing page sanitizer uses. @types/jsdom pulls the whole DOM library (`lib.dom`) into the
 * program, which would retype server globals such as `fetch` bodies across the core; the sanitizer works with the
 * structural types in landing-sanitize.ts instead.
 */
declare module "jsdom" {
  export class VirtualConsole {}
  export class JSDOM {
    constructor(html?: string, options?: { virtualConsole?: VirtualConsole });
    readonly window: { readonly document: unknown; close(): void };
  }
}
