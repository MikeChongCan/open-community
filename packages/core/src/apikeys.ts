import { and, eq, gt, isNull, or } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import type { AgentPolicy, ApiKeyScopes, Viewer } from "./context";

const { agents, apiKeys, actors } = schema;
const PREFIX = "tk_";

const sha256 = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");

/** Issue a key for an actor. The plaintext is returned once and never stored. */
export async function issueApiKey(db: Db, input: { actorId: string; name: string; scopes: ApiKeyScopes; expiresAt?: Date }) {
  const secret = PREFIX + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  await db.insert(apiKeys).values({
    actorId: input.actorId,
    name: input.name,
    prefix: secret.slice(0, 10),
    hashedKey: sha256(secret),
    scopes: input.scopes,
    expiresAt: input.expiresAt,
  });
  return secret;
}

export async function viewerFromApiKey(db: Db, secret: string): Promise<Viewer | null> {
  if (!secret.startsWith(PREFIX)) return null;
  const [row] = await db
    .select({ key: apiKeys, actor: actors })
    .from(apiKeys)
    .innerJoin(actors, eq(actors.id, apiKeys.actorId))
    .where(
      and(
        eq(apiKeys.hashedKey, sha256(secret)),
        isNull(apiKeys.revokedAt),
        or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, new Date())),
      ),
    );
  if (!row || row.actor.status !== "active") return null;
  await db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, row.key.id));
  const agent = row.actor.kind === "agent" ? await agentPolicy(db, row.actor.id) : undefined;
  return {
    id: row.actor.id,
    communityId: row.actor.communityId,
    kind: row.actor.kind,
    role: row.actor.role,
    scopes: row.key.scopes,
    ...(agent ? { agent } : {}),
  };
}

/** The admins' settings for an agent, read on every request so changes apply at once. */
export async function agentPolicy(db: Db, agentId: string): Promise<AgentPolicy | undefined> {
  const [a] = await db
    .select({ spacePermissions: agents.spacePermissions, approvalActions: agents.approvalActions, dailyQuota: agents.dailyQuota, skipIfAnswered: agents.skipIfAnswered })
    .from(agents)
    .where(eq(agents.actorId, agentId));
  return a;
}
