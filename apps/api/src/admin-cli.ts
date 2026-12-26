import { parseArgs } from "node:util";
import { call, ORPCError, ValidationError } from "@orpc/server";
import type { Auth } from "@terminus/auth";
import { assertVerifiedAccount, defaultCommunity, ensureMember, inviteAsOperator, memberByEmail, OperatorRefusal, realtimeFor, setRoleAsOperator, type CommunityRole, type Viewer } from "@terminus/core";
import { schema, type Db } from "@terminus/db";
import type { TerminusModule } from "@terminus/sdk";
import { and, eq } from "drizzle-orm";
import { deploymentServices } from "./deployment";
import { operatorProcedures } from "./mcp";
import { procedureContext, type ProcedureContext } from "./procedures";

/**
 * The operator's admin CLI (`bun run admin …` in an edition, or in the API container): administration from a shell on
 * the server, without a browser or SQL. Accounts are made the way a sign-up makes them, and every other action is a
 * procedure called through the real router (same validation, permission checks and audit log as the apps and MCP),
 * as a person of the community.
 */

const USAGE = `Usage: bun run admin <command> [options]

  user create --email <e> [--name <n>] [--role admin|moderator|member]
      Create the account as a sign-up would (email verified, member of COMMUNITY_SLUG with the role; default member).
      Idempotent: an existing account keeps its membership, and its role unless --role is given. The person then signs in with an
      emailed code or link.
  user set-role --email <e> --role admin|moderator|member
  procedures [filter]
      The procedures 'call' can run (the same set MCP exposes), with their summaries.
  call <procedure> [--as <email>] [--input '<json>'] [--field key=value ...]
      Call a procedure (e.g. landing.saveDraft) as a person: --as, else ADMIN_EMAIL, else the community's only admin.
      Fields are merged into --input: key=value (a string), key:=json (a number, boolean, object, …), key=@path (a
      file's text), key=@- (stdin), key:=@path (JSON from a file). Dotted keys nest (a.b=x). Prints the result as JSON.
  landing push --locale <l> --file <path|-> [--publish] [--note <n>] [--as <email>]
      Save a landing page draft from a file (or stdin) and, with --publish, publish it. Warnings go to stderr.
`;

const ROLES: readonly CommunityRole[] = ["admin", "moderator", "member"];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const isHelp = (command: string | undefined) => !command || command === "help" || command === "--help" || command === "-h";

/** A mistake in how the CLI was called, or a refusal: printed without a stack trace, exit code 1. */
class CliError extends Error {}

export type AdminIo = {
  out: (text: string) => Promise<unknown>;
  err: (text: string) => Promise<unknown>;
  readStdin: () => Promise<string>;
  readFile: (path: string) => Promise<string>;
};

/** What the CLI works with: the deployment's database, auth and procedures (see `deploymentServices`). */
export type AdminEnv = {
  db: Db;
  auth: Auth;
  procedures: ProcedureContext;
  communitySlug?: string;
  /** The default person `call` acts as (ADMIN_EMAIL). */
  adminEmail?: string;
};

const processIo: AdminIo = {
  out: (text) => Bun.write(Bun.stdout, text),
  err: (text) => Bun.write(Bun.stderr, text),
  readStdin: () => Bun.stdin.text(),
  readFile: (path) => Bun.file(path).text(),
};

/** Runs one command with the deployment's services built from the environment; returns the exit code. */
export async function runAdminCli(modules: TerminusModule[] = [], argv: string[] = process.argv.slice(2), io: AdminIo = processIo) {
  if (isHelp(argv[0])) return io.out(USAGE).then(() => 0);
  let services: ReturnType<typeof deploymentServices> | undefined;
  try {
    services = deploymentServices();
    // Better Auth finishes setting up (it registers the MCP resource) before the command runs and the database closes.
    await services.auth.$context;
    const realtime = realtimeFor(services.redis, (e) => void io.err(`realtime: ${describeError(e)}\n`));
    const procedures = procedureContext(services.db, modules, { ...services.procedureOptions, realtime });
    return await adminCli({ db: services.db, auth: services.auth, procedures, communitySlug: services.procedureOptions.communitySlug, adminEmail: process.env.ADMIN_EMAIL }, argv, io);
  } catch (error) {
    await io.err(`${describeError(error)}\n`);
    return 1;
  } finally {
    services?.redis?.close();
    await services?.db.$client.end();
  }
}

/** The CLI itself, given its services (tests pass their own). Returns the exit code: 0 done, 1 failed or refused. */
export async function adminCli(env: AdminEnv, argv: string[], io: AdminIo = processIo): Promise<number> {
  const [command, sub] = argv;
  try {
    if (isHelp(command)) {
      await io.out(USAGE);
      return 0;
    }
    if (command === "user" && sub === "create") return await userCreate(env, argv.slice(2), io);
    if (command === "user" && sub === "set-role") return await userSetRole(env, argv.slice(2), io);
    if (command === "procedures") return await listProcedures(env, argv.slice(1), io);
    if (command === "call") return await callCommand(env, argv.slice(1), io);
    if (command === "landing" && sub === "push") return await landingPush(env, argv.slice(2), io);
    throw new CliError(`Unknown command: ${argv.join(" ")}\n\n${USAGE}`);
  } catch (error) {
    await io.err(`${describeError(error)}\n`);
    return 1;
  }
}

function describeError(error: unknown) {
  if (error instanceof CliError || error instanceof OperatorRefusal) return error.message;
  if (error instanceof ORPCError) {
    const issues = error.cause instanceof ValidationError ? error.cause.issues.map((i) => `  ${i.path?.map((p) => (typeof p === "object" ? p.key : p)).join(".") || "(input)"}: ${i.message}`) : [];
    return [`${error.code}: ${error.message}`, ...issues].join("\n");
  }
  // Better Auth refusals from the sign-up hooks (banned email, invite-only, …) carry their code in the body.
  const body = (error as { body?: { code?: string; message?: string } })?.body;
  if (body?.message) return `${body.code ?? "ERROR"}: ${body.message}`;
  if (!(error instanceof Error)) return String(error);
  // Database errors say what went wrong in their cause (e.g. a missing table: run `migrate` first).
  return error.cause instanceof Error ? `${error.stack ?? error.message}\ncaused by: ${error.cause.message}` : (error.stack ?? error.message);
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

function emailOption(value: string | undefined, flag = "--email") {
  const email = value?.trim().toLowerCase();
  if (!email) throw new CliError(`${flag} is required`);
  if (!EMAIL.test(email)) throw new CliError(`${flag}: not an email address: ${value}`);
  return email;
}

function roleOption(value: string | undefined): CommunityRole {
  const role = value;
  if (!role || !ROLES.includes(role as CommunityRole)) throw new CliError(`--role must be one of ${ROLES.join(", ")}`);
  return role as CommunityRole;
}

const memberSummary = (actor: typeof schema.actors.$inferSelect) => ({ actorId: actor.id, handle: actor.handle, role: actor.role, status: actor.status, userId: actor.userId });

/**
 * The account as a sign-up makes it. A member with the email (and the role) is made first, as ADMIN_EMAIL is at
 * bootstrap; the account is then created with its email verified through Better Auth's user hooks, which let an
 * invited email in (invite-only and waitlist communities too) and claim that member. Existing accounts and members are
 * kept and given the role.
 */
async function userCreate(env: AdminEnv, args: string[], io: AdminIo) {
  const { values } = parseArgs({ args, options: { email: { type: "string" }, name: { type: "string" }, role: { type: "string" } }, strict: true });
  const email = emailOption(values.email);
  // Without --role a new member is a member, and an existing one keeps their role.
  const role = values.role === undefined ? undefined : roleOption(values.role);
  const community = await defaultCommunity(env.db, env.communitySlug);
  const [existingUser] = await env.db.select().from(schema.users).where(eq(schema.users.email, email));
  // An unverified account may be anyone's (a password sign-up with this email): it gets no membership or role from here.
  if (existingUser) await assertVerifiedAccount(env.db, existingUser.id, email);
  const before = await memberByEmail(env.db, community.id, email);
  if (before?.status === "banned") throw new CliError(`${email} is banned from ${community.slug}; reinstate them (members.setStatus) first`);
  // The member first (invited, so invite-only and waitlist communities let the account in), then the account, which
  // claims it through the sign-up hooks; a failure removes the member made here again.
  const { actor: joined } = await inviteAsOperator(env.db, { communityId: community.id, email, role: role ?? "member", displayName: values.name }, async () => {
    if (!existingUser) await env.auth.createVerifiedLogin({ email, name: values.name?.trim() || email.split("@")[0]! });
    // A verified account without a member here yet joins as at sign-in, claiming the member with its email.
    else await ensureMember(env.db, { id: existingUser.id, name: existingUser.name, email: existingUser.email, image: existingUser.image ?? null }, community);
  });
  const [user] = await env.db.select().from(schema.users).where(eq(schema.users.email, email));
  if (!user || joined.userId !== user.id) throw new Error(`The account for ${email} did not claim its member in ${community.slug} (member ${joined.id})`);
  const { actor, changed } = role ? await setRoleAsOperator(env.db, joined, role) : { actor: joined, changed: false };
  await io.out(
    json({
      email,
      community: community.slug,
      account: existingUser ? "exists" : "created",
      emailVerified: user.emailVerified,
      member: memberSummary(actor),
      roleChanged: changed,
      signIn: "Sign in on the web app with an emailed code or link to this address.",
    }),
  );
  if (actor.status !== "active") await io.err(`Note: the membership is ${actor.status}; approve it in Admin → Members before the role applies.\n`);
  return 0;
}

async function userSetRole(env: AdminEnv, args: string[], io: AdminIo) {
  const { values } = parseArgs({ args, options: { email: { type: "string" }, role: { type: "string" } }, strict: true });
  const email = emailOption(values.email);
  const role = roleOption(values.role);
  const community = await defaultCommunity(env.db, env.communitySlug);
  const member = await memberByEmail(env.db, community.id, email);
  if (!member) throw new CliError(`No member of ${community.slug} has the email ${email}; create one with: admin user create --email ${email} --role ${role}`);
  const { actor, changed } = await setRoleAsOperator(env.db, member, role);
  await io.out(json({ email, community: community.slug, member: memberSummary(actor), roleChanged: changed }));
  return 0;
}

async function listProcedures(env: AdminEnv, args: string[], io: AdminIo) {
  const { positionals, values } = parseArgs({ args, options: { json: { type: "boolean" } }, allowPositionals: true, strict: true });
  const filter = positionals[0]?.toLowerCase();
  const rows = [...operatorProcedures(env.procedures.router)]
    .filter((p) => !filter || p.name.toLowerCase().includes(filter))
    .map((p) => ({ name: p.name, method: p.route.method ?? "POST", summary: p.route.summary ?? "" }));
  if (values.json) {
    await io.out(json(rows));
    return 0;
  }
  const width = Math.max(0, ...rows.map((r) => r.name.length));
  await io.out(rows.map((r) => `${r.name.padEnd(width)}  ${r.method.padEnd(6)}  ${r.summary}`).join("\n") + (rows.length ? "\n" : ""));
  return 0;
}

/**
 * The person `call` acts as: the account with `--as`, else ADMIN_EMAIL, else the community's only active human admin.
 * Their member is found as for an OAuth token (`memberForUser`): in the deployment's community first.
 */
async function viewerFor(env: AdminEnv, as: string | undefined): Promise<Viewer> {
  let email = as ? emailOption(as, "--as") : env.adminEmail?.trim().toLowerCase();
  if (!email) {
    const community = await defaultCommunity(env.db, env.communitySlug);
    const admins = await env.db
      .select({ email: schema.users.email })
      .from(schema.actors)
      .innerJoin(schema.users, eq(schema.users.id, schema.actors.userId))
      .where(and(eq(schema.actors.communityId, community.id), eq(schema.actors.kind, "human"), eq(schema.actors.role, "admin"), eq(schema.actors.status, "active")));
    if (admins.length !== 1) throw new CliError(admins.length ? `${community.slug} has ${admins.length} admins; say who acts with --as <email>` : `${community.slug} has no admin with an account yet; create one with: admin user create --email <e> --role admin`);
    email = admins[0]!.email;
  }
  const [user] = await env.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email));
  if (!user) throw new CliError(`No account has the email ${email}; create it with: admin user create --email ${email}`);
  const actor = await env.auth.memberForUser(user.id);
  if (!actor) throw new CliError(`${email} is not a member of any community`);
  if (actor.status !== "active") throw new CliError(`${email}'s membership is ${actor.status}`);
  return { id: actor.id, communityId: actor.communityId, kind: actor.kind, role: actor.role, status: actor.status };
}

/** Calls a procedure through the router (input validation, permission checks, audit log) as `--as`. */
async function invoke(env: AdminEnv, name: string, input: unknown, as: string | undefined) {
  const found = [...operatorProcedures(env.procedures.router)].find((p) => p.name === name);
  if (!found) throw new CliError(`No procedure named ${name}; list them with: admin procedures`);
  const context = env.procedures.contextFor(await viewerFor(env, as), { via: "cli" });
  return call(found.procedure as never, input, { context });
}

/** A field's value: `@-` is stdin, `@path` a file's text, anything else itself; `:=` parses it as JSON. */
async function fieldValue(raw: string, asJson: boolean, io: AdminIo) {
  const text = raw === "@-" ? await io.readStdin() : raw.startsWith("@") ? await io.readFile(raw.slice(1)) : raw;
  if (!asJson) return text;
  try {
    return JSON.parse(text);
  } catch {
    throw new CliError(`Not JSON: ${raw.length > 80 ? `${raw.slice(0, 80)}…` : raw}`);
  }
}

function setPath(target: Record<string, unknown>, key: string, value: unknown) {
  const parts = key.split(".");
  let node = target;
  for (const part of parts.slice(0, -1)) {
    if (typeof node[part] !== "object" || node[part] === null) node[part] = {};
    node = node[part] as Record<string, unknown>;
  }
  node[parts.at(-1)!] = value;
}

async function callCommand(env: AdminEnv, args: string[], io: AdminIo) {
  const { positionals, values } = parseArgs({ args, options: { as: { type: "string" }, input: { type: "string" }, field: { type: "string", multiple: true } }, allowPositionals: true, strict: true });
  const [name, ...extra] = positionals;
  if (!name || extra.length) throw new CliError("Usage: admin call <procedure> [--as <email>] [--input '<json>'] [--field key=value ...]");
  const input = values.input ? await fieldValue(values.input, true, io) : {};
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new CliError("--input must be a JSON object");
  for (const field of values.field ?? []) {
    const match = field.match(/^([^=:]+)(:?=)([\s\S]*)$/);
    if (!match) throw new CliError(`--field ${field}: expected key=value, key:=json, key=@path or key=@-`);
    setPath(input as Record<string, unknown>, match[1]!, await fieldValue(match[3]!, match[2] === ":=", io));
  }
  await io.out(json(await invoke(env, name, input, values.as)));
  return 0;
}

async function landingPush(env: AdminEnv, args: string[], io: AdminIo) {
  const { values } = parseArgs({ args, options: { locale: { type: "string" }, file: { type: "string" }, publish: { type: "boolean" }, note: { type: "string" }, as: { type: "string" } }, strict: true });
  if (!values.locale) throw new CliError("--locale is required (e.g. en, zh-CN)");
  if (!values.file) throw new CliError("--file is required (a path, or - for stdin)");
  const html = values.file === "-" ? await io.readStdin() : await io.readFile(values.file);
  const saved = (await invoke(env, "landing.saveDraft", { locale: values.locale, html, ...(values.note ? { note: values.note } : {}) }, values.as)) as { versionId: string; warnings: string[] };
  for (const warning of saved.warnings) await io.err(`warning: ${warning}\n`);
  const published = values.publish ? await invoke(env, "landing.publish", { locale: values.locale, versionId: saved.versionId }, values.as) : null;
  await io.out(json({ locale: values.locale, versionId: saved.versionId, warnings: saved.warnings, published }));
  return 0;
}
