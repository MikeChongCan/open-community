import type { Auth } from "@terminus/auth";
import { DEFAULT_BRAND, type Brand } from "@terminus/config/brand";
import { InProcessRealtime, settingsFor, storageVideoHost, type Ai, type CoursePurchaseProvider, type Ctx, type FilesDeps, type Realtime, type SettingsStore, type VideoHosting, type Viewer } from "@terminus/core";
import type { Db } from "@terminus/db";
import type { TerminusModule } from "@terminus/sdk";
import { composeRouter } from "./modules";

/** What procedures are given in their context, whoever calls them (the apps, REST, MCP, the admin CLI). */
export type ProcedureOptions = {
  /** Session auth for humans (web, mobile). Without it only API keys are accepted. */
  auth?: Auth;
  /** Public URL of the web app, for links in emails. */
  webUrl?: string;
  /** Live chat updates; in-process by default (one API process). */
  realtime?: Realtime;
  /** Verifies one-click unsubscribe links (the worker signs them with the same secret). */
  secret?: string;
  /** The community the public About page shows by default (as for sign-up); otherwise the oldest one. */
  communitySlug?: string;
  /** Embeddings and text generation for search, Ask and summaries; default: configured from the environment. */
  ai?: Ai;
  /** File storage for uploads, and the API's public URL the files are served from (`/files/<key>`; see `fileUrl`). Without it uploads are off. */
  files?: FilesDeps;
  /**
   * The deployment's brand (BRAND_*; see @terminus/config/brand): page title, PWA manifest, OpenAPI title. A function is
   * called per request (the server passes `settingsBrand`, so brand settings saved in the settings center apply). Default: the neutral one.
   */
  brand?: Brand | (() => Promise<Brand>);
  /** Lesson video hosting (VIDEO_PROVIDER; see `videoHostingFromEnv`). Default: the file storage, when `files` is set. */
  videos?: VideoHosting;
  /** Runtime settings (email, storage, payments, brand); default: `settingsFor(db)`. */
  settings?: SettingsStore;
};

/** Per call: who calls, through what, and with which session or OAuth client. */
export type CallerContext = Pick<Ctx, "session" | "locale" | "via" | "oauthClientId" | "verifyHuman"> & { requestId?: string };

/**
 * The router of core and modules, and the one place a procedure context is built from the deployment's services. The
 * HTTP app (sessions, API keys, MCP OAuth tokens) and the admin CLI both build each call's `Ctx` with `contextFor`.
 */
export function procedureContext(db: Db, modules: TerminusModule[], { auth, webUrl, realtime = new InProcessRealtime(), secret, communitySlug, ai, files, brand = DEFAULT_BRAND, videos: videoOption, settings = settingsFor(db) }: ProcedureOptions) {
  // Videos default to the file storage (S3-compatible or the API's disk); local stream links are signed with `videoSecret`.
  const videoSecret = secret ?? crypto.randomUUID();
  const videos: VideoHosting | undefined =
    videoOption ??
    (files
      ? (() => {
          const storage = storageVideoHost({ storage: files.storage, secret: videoSecret });
          return { primary: storage, hosts: { storage } };
        })()
      : undefined);
  const router = composeRouter(modules);
  const currentBrand = typeof brand === "function" ? brand : async () => brand;
  // Prices of paid courses come from the payment module, when the deployment loads one.
  const purchaseProvider = modules.find((m) => m.coursePurchase)?.coursePurchase;
  // The payment module learns which community is the deployment's own (its Stripe account is the instance's).
  const coursePurchase: CoursePurchaseProvider | undefined = purchaseProvider && ((pdb, input) => purchaseProvider(pdb, { ...input, communitySlug }));
  // A media server for live rooms, when a module provides one (else the core's peer-to-peer mesh).
  const liveProvider = modules.find((m) => m.liveProvider)?.liveProvider;
  // A module subscribes confirmed waitlist sign-ups to its newsletter (the form then offers it).
  const newsletterSignup = modules.some((m) => !!m.events?.["waitlist.confirmed"]?.length);
  const contextFor = (viewer: Viewer, caller: CallerContext = {}): Ctx =>
    ({ db, viewer, sendEmail: auth?.sendEmail, webUrl, secret, realtime, ai, files, videos, coursePurchase, communitySlug, settings, liveProvider, brand: currentBrand, newsletterSignup, ...caller }) as Ctx;
  return { router, realtime, settings, videos, videoSecret, brand: currentBrand, coursePurchase, newsletterSignup, contextFor };
}

export type ProcedureContext = ReturnType<typeof procedureContext>;
