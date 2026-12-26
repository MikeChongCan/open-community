import path from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { CLIENT_IP_HEADER } from "@terminus/auth";
import {
  agentEventHandlers,
  aiFromEnv,
  bootstrapCommunity,
  deploymentBrand,
  drainOutbox,
  eventEventHandlers,
  expoPushSender,
  checkPushReceipts,
  logPushSender,
  mailerFromEnv,
  mergeEventHandlers,
  notificationEventHandlers,
  notifyClosedPolls,
  onboardingEventHandlers,
  publishScheduledPosts,
  purchaseEventHandlers,
  purgeAbandonedUploads,
  refreshProcessingVideos,
  recordWorkerHeartbeat,
  pruneOutbox,
  purgeDeletedSpaces,
  pruneWaitlistAttempts,
  realtimeFor,
  reconcileEventInvitations,
  redisFromEnv,
  runEventEndedWorkflows,
  runScheduledDigests,
  sendAssignmentDueReminders,
  sendCourseUnlockNotices,
  sendEventReminders,
  suggestBehindScheduleNudges,
  syncSearchIndex,
  withJobLock,
  waitlistEventHandlers,
  workflowEventHandlers,
  type DeliveryDeps,
  type SendEmail,
} from "@terminus/core";
import { connectionOptions, createDb, readSecret } from "@terminus/db";
import type { TerminusModule } from "@terminus/sdk";
import { createApp } from "./app";
import { authSecret, deploymentServices, webOrigins, webUrl } from "./deployment";
import { composeEventHandlers } from "./modules";
import { defaultWebDist } from "./static";
import { turnstileFromEnv } from "./turnstile";
import { clientAddress, errorReporterFromEnv, log, reportProcessErrors } from "./observability";

export { runAdminCli } from "./admin-cli";

/** Entry points shared by the core (no modules) and every edition (core + chosen modules). */

export function startServer(modules: TerminusModule[] = [], port = Number(process.env.PORT ?? 3000)) {
  const reporter = errorReporterFromEnv("api");
  reportProcessErrors(reporter);
  const { db, mail, redis, auth, files, videos, brand, procedureOptions } = deploymentServices(port);
  const realtime = realtimeFor(redis, (e) => reporter.capture(e, { task: "realtime" }));
  // The web app is served from the same origin when it has been built (`bun run build`, or the Docker image).
  const webDist = defaultWebDist();
  const turnstile = turnstileFromEnv();
  const app = createApp(db, modules, { ...procedureOptions, corsOrigins: webOrigins(), webDist, reporter, logRequests: true, realtime, turnstile });
  const server = Bun.serve({
    port,
    // The client's address for sign-in rate limits (a header from the client itself is replaced, never trusted).
    fetch: (req, srv) => {
      const headers = new Headers(req.headers);
      const ip = clientAddress(srv.requestIP(req)?.address, req.headers.get("x-forwarded-for"));
      if (ip) headers.set(CLIENT_IP_HEADER, ip);
      else headers.delete(CLIENT_IP_HEADER);
      return app.fetch(new Request(req, { headers }));
    },
    maxRequestBodySize: 64 * 1024 * 1024,
  });
  // Uploads started but never completed are removed hourly (here rather than in the worker: local files live on this server).
  // One API process at a time when there are several.
  const purge = () => withJobLock(db, "purge uploads", () => purgeAbandonedUploads(db, files.storage)).catch((e) => reporter.capture(e, { task: "purge uploads" }));
  setInterval(purge, 3_600_000).unref();
  // Stream videos still processing are checked every five minutes (a webhook, when configured, reports sooner).
  if (videos.stream) {
    const refresh = () => withJobLock(db, "refresh videos", () => refreshProcessingVideos(db, videos)).catch((e) => reporter.capture(e, { task: "refresh videos" }));
    setInterval(refresh, 300_000).unref();
  }
  log.info("api listening", { url: `http://localhost:${server.port}`, modules: modules.map((m) => m.id), brand: brand.name, webDist: webDist ?? null, email: mail.transport.name, storage: files.storage.name, videos: videos.primary.provider, realtime: redis ? "redis" : "in-process", turnstile: !!turnstile, mcpOAuth: auth.mcpResource });
  return server;
}

/**
 * Delivers domain events: notification email and push, the welcome DM and course purchase confirmations (core), then module handlers. Also publishes scheduled
 * posts, purges the space trash, announces dripped course sections, reminds students of assignments due within 24 hours,
 * suggests reminders for students behind schedule (for instructors to send), sends event reminders, keeps event invitations in line
 * with space membership (outbox events from a trigger, plus a sweep), sends the daily summaries and weekly digests, tells
 * creators when their polls close, and keeps the semantic search index in sync (embedding new and changed posts, comments
 * and lessons; removing held, hidden and deleted ones). Agents are woken from the outbox (their event streams and signed
 * webhooks, retried with backoff), and workflows run there too (plus a sweep for ended events).
 * Waitlist emails (confirmation, invitation, "we're open") go out from the outbox; old waitlist rate-limit attempts are pruned hourly.
 * Email goes out through EMAIL_PROVIDER (see `emailTransportFromEnv`); push goes through Expo when EXPO_PUSH=1 (EXPO_ACCESS_TOKEN optional) and is logged otherwise;
 * Expo's push receipts are read 15 minutes later and devices reported as unregistered are forgotten.
 * Task failures and events given up on go to the error reporter; the last drain is recorded for `/ready` (WORKER_NAME, default
 * "worker"; give each worker its own name when running several).
 * Several workers may run: they drain the outbox together (each event is locked by the worker handling it), and each
 * scheduled task runs in one worker at a time (`withJobLock`); a worker that finds a task taken skips it until its next turn.
 */
export async function runWorker(modules: TerminusModule[] = [], opts: { sendEmail?: SendEmail } = {}) {
  const reporter = errorReporterFromEnv("worker");
  reportProcessErrors(reporter);
  const failed = (task: string) => (error: unknown) => reporter.capture(error, { task });
  const redis = redisFromEnv();
  const realtime = redis ? realtimeFor(redis, failed("realtime")) : undefined;
  const name = process.env.WORKER_NAME || "worker";
  const db = createDb();
  // A scheduled task, in one worker at a time; failures are reported and the loop goes on.
  const job = <T>(task: string, run: () => Promise<T>) => withJobLock(db, task, run).catch((e) => (failed(task)(e), undefined));
  const deps: DeliveryDeps = {
    // The same mailer as the API (EMAIL_PROVIDER: resend, smtp, or log for development). A failed send throws, and the outbox retries it.
    sendEmail: opts.sendEmail ?? mailerFromEnv(db, undefined, webUrl()).sendEmail,
    push: process.env.EXPO_PUSH === "1" ? expoPushSender({ accessToken: readSecret("EXPO_ACCESS_TOKEN") }) : logPushSender,
    webUrl: webUrl(),
    secret: authSecret(),
  };
  const ai = aiFromEnv();
  const handlers = composeEventHandlers(
    modules,
    mergeEventHandlers(notificationEventHandlers(deps), onboardingEventHandlers(), eventEventHandlers(deps), purchaseEventHandlers(deps), waitlistEventHandlers(deps), agentEventHandlers(), workflowEventHandlers({ ai })),
  );
  let nextPurge = 0;
  let nextDigests = 0;
  let nextPushReceipts = 0;
  let nextUnlockNotices = 0;
  let nextBehind = 0;
  let nextInvitationSweep = 0;
  let nextIndexSync = 0;
  let nextHeartbeat = 0;
  const { embedder } = ai;
  // Modules' periodic jobs (e.g. commerce-stripe ending past-due access after its grace period).
  const moduleJobs = modules.flatMap((m) => (m.scheduled ?? []).map((j) => ({ ...j, task: `${m.id}: ${j.name}`, next: 0 })));
  for (;;) {
    for (const j of moduleJobs) {
      if (Date.now() < j.next) continue;
      await job(j.task, () => j.run({ db, sendEmail: deps.sendEmail, webUrl: deps.webUrl, secret: deps.secret }));
      j.next = Date.now() + j.everyMs;
    }
    // Push receipts: devices Apple or Google no longer deliver to are forgotten (checked every 15 minutes).
    if (Date.now() >= nextPushReceipts) {
      await job("push receipts", () => checkPushReceipts(db, deps.push!));
      nextPushReceipts = Date.now() + 900_000;
    }
    // Daily summaries and weekly digests (idempotent per member and period), checked every 10 minutes.
    if (Date.now() >= nextDigests) {
      await job("digests", () => runScheduledDigests(db, deps));
      nextDigests = Date.now() + 600_000;
    }
    // Spaces left in the trash past the restore window, and old delivered outbox events, are removed for good (checked hourly).
    if (Date.now() >= nextPurge) {
      await job("purge deleted spaces", () => purgeDeletedSpaces(db));
      await job("prune outbox", () => pruneOutbox(db));
      await job("prune waitlist attempts", () => pruneWaitlistAttempts(db));
      nextPurge = Date.now() + 3_600_000;
    }
    // Scheduled posts go out as soon as their time comes (the outbox then carries their events).
    await job("publish scheduled posts", () => publishScheduledPosts(db, new Date(), realtime));
    // Students hear when a dripped course section opens for them (once per member and section).
    if (Date.now() >= nextUnlockNotices) {
      await job("course unlock notices", () => sendCourseUnlockNotices(db));
      // Assignments due within 24 hours (once per student, assignment and due date).
      await job("assignment reminders", () => sendAssignmentDueReminders(db));
      // Event reminders and recaps (once per reminder, recipient and send time).
      await job("event reminders", () => sendEventReminders(db, { webUrl: deps.webUrl }));
      // Polls whose deadline passed: their creator hears they closed (once per deadline).
      await job("closed polls", () => notifyClosedPolls(db));
      // "Event ended" workflows (once per workflow and event).
      await job("event-ended workflows", () => runEventEndedWorkflows(db, { ai }));
      nextUnlockNotices = Date.now() + 60_000;
    }
    // Students behind schedule become reminder suggestions for those who teach (hourly; one open suggestion each).
    if (Date.now() >= nextBehind) {
      await job("behind-schedule suggestions", () => suggestBehindScheduleNudges(db));
      nextBehind = Date.now() + 3_600_000;
    }
    // Invitations follow space membership through the outbox; this sweep catches anything missed (every 10 minutes).
    if (Date.now() >= nextInvitationSweep) {
      await job("event invitations", () => reconcileEventInvitations(db));
      nextInvitationSweep = Date.now() + 600_000;
    }
    // The semantic index follows content within seconds; a full batch means more is waiting, so go again soon.
    if (Date.now() >= nextIndexSync) {
      const r = await job("search index", () => syncSearchIndex(db, embedder));
      nextIndexSync = Date.now() + ((r?.embedded ?? 0) >= 32 ? 0 : 15_000);
    }
    let drained = true;
    const n = await drainOutbox(db, handlers, 100, (error, event) =>
      reporter.capture(error, { task: "outbox", eventType: event.type, eventId: event.id }),
    ).catch((e) => (failed("outbox")(e), (drained = false), 0));
    // The heartbeat (last successful drain) is written at most every 15 seconds.
    if (drained && Date.now() >= nextHeartbeat) {
      await recordWorkerHeartbeat(db, name).catch(failed("heartbeat"));
      nextHeartbeat = Date.now() + 15_000;
    }
    if (n === 0) await Bun.sleep(1000);
  }
}

/**
 * Applies core migrations, then each module's, each tracked in its own journal table.
 * With COMMUNITY_SLUG set, also creates that community on a fresh database (ADMIN_EMAIL becomes its admin).
 */
export async function runMigrations(modules: TerminusModule[] = []) {
  const sql = postgres(process.env.DATABASE_URL!, { ...connectionOptions(), max: 1 });
  const db = drizzle(sql);
  await migrate(db, { migrationsFolder: path.resolve(import.meta.dirname, "../../../packages/db/migrations") });
  console.log("core: migrated");
  for (const m of modules) {
    if (!m.migrations) continue;
    await migrate(db, { migrationsFolder: m.migrations.folder, migrationsTable: `__drizzle_migrations_${m.id.replace(/-/g, "_")}` });
    console.log(`${m.id}: migrated`);
  }
  await sql.end();
  const slug = process.env.COMMUNITY_SLUG;
  if (slug) {
    const db = createDb();
    // A new community starts with the deployment brand's name, logo and colour unless COMMUNITY_NAME says otherwise.
    const brand = deploymentBrand();
    const r = await bootstrapCommunity(db, {
      slug,
      name: process.env.COMMUNITY_NAME || (process.env.BRAND_NAME ? brand.name : undefined),
      adminEmail: process.env.ADMIN_EMAIL,
      logoUrl: brand.logoUrl,
      brandColor: process.env.BRAND_COLOR ? brand.color : null,
      language: brand.defaultLocale,
    });
    console.log(`community ${slug}: ${r.created ? "created" : "exists"}${r.adminCreated ? ", admin invited" : ""}`);
    await db.$client.end();
  }
}
