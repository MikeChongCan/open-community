import type { ErrorParams, ErrorReason } from "@terminus/contract/errors";
import type { Db, schema } from "@terminus/db";
import type { Ai } from "./ai";
import type { SendEmail } from "./email";
import type { Realtime } from "./realtime";
import type { FilesDeps } from "./uploads";

export type ApiKeyScopes = { actions: string[]; spaceIds?: string[] };

/**
 * What admins set on an agent (issue #17), applied to every request it makes, whichever key it uses: the
 * space × action matrix, actions that wait for a person, a daily write quota and the "skip if answered" rule.
 */
export type AgentPolicy = {
  spacePermissions: schema.AgentSpacePermissions | null;
  approvalActions: string[];
  dailyQuota: number | null;
  skipIfAnswered: "off" | "any_human" | "staff" | "accepted";
};

export type Viewer = {
  id: string;
  communityId: string;
  kind: "human" | "agent";
  role: "admin" | "moderator" | "member";
  /** `pending` members (awaiting join approval) may only read and submit their join request or accept an invite. */
  status?: "active" | "pending";
  /** Present when the request is authenticated with an API key (agents, integrations). */
  scopes?: ApiKeyScopes;
  /** Present when an agent acts on behalf of a human member. */
  viaAgentId?: string;
  /** Agents: the admins' settings for it (absent for people, and for agents without an `agents` row). */
  agent?: AgentPolicy;
};

/** The signed-in person behind a human session (Better Auth), as opposed to their member in one community. */
export type SessionUser = { id: string; name: string; email: string; image: string | null };

export type Ctx = {
  db: Db;
  viewer: Viewer;
  /** Human sessions only (never API keys): the session the viewer was resolved from, which switches communities. */
  session?: { id: string; user: SessionUser };
  /** Delivers emails (invitations, seats). Absent in contexts that never send mail (then they are logged). */
  sendEmail?: SendEmail;
  /** Public URL of the web app, for links in emails. */
  webUrl?: string;
  /** Auth secret used to sign public links, when configured. */
  secret?: string;
  /** Live chat updates. Absent where nobody listens (workers, scripts). */
  realtime?: Realtime;
  /** Embeddings and text generation (search, "问知了", summaries); absent: configured from the environment. */
  ai?: Ai;
  /** File storage for uploads (API only). */
  files?: FilesDeps;
};

/**
 * A refusal the API reports as `code` with an English `message` (for API and MCP consumers). `reason` is the stable
 * code the apps translate (ERROR_TEXT in @terminus/contract/errors), `params` fill its placeholders.
 */
export class DomainError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "FORBIDDEN" | "BAD_REQUEST" | "CONFLICT" | "TOO_MANY_REQUESTS",
    message: string,
    readonly reason?: ErrorReason,
    readonly params?: ErrorParams,
  ) {
    super(message);
  }

  /** What the API sends besides code and message (the `data` of an RPC error). */
  get data() {
    return this.reason ? { reason: this.reason, ...(this.params ? { params: this.params } : {}) } : undefined;
  }
}
