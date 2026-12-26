import { boolean, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { createdAt, id, updatedAt } from "./_shared";

export const actorKind = pgEnum("actor_kind", ["human", "agent"]);
export const communityRole = pgEnum("community_role", ["admin", "moderator", "member"]);
/** `pending`: signed up to a community that requires approval, waiting on a join request. */
export const actorStatus = pgEnum("actor_status", ["active", "pending", "banned", "deactivated"]);
/** How people get in: anyone, after admins approve a join request, or only with an invitation. */
export const joinPolicy = pgEnum("join_policy", ["open", "approval", "invite"]);
/** Why a member is in a space. Access-group grants are revoked with the group; manual ones are kept. */
export const spaceMemberSource = pgEnum("space_member_source", ["manual", "access_group", "import"]);
export const spaceType = pgEnum("space_type", ["posts", "chat", "events", "course", "images", "members"]);
export const spaceVisibility = pgEnum("space_visibility", ["open", "private", "secret"]);
export const spaceRole = pgEnum("space_role", ["admin", "moderator", "member"]);
/** Popular = most comments; likes = most reactions; activity = latest comment; top_* = most likes + comments among posts of that window. */
export const postSort = pgEnum("post_sort", ["latest", "oldest", "popular", "likes", "activity", "alphabetical", "top_7d", "top_30d"]);
export const commentSort = pgEnum("comment_sort", ["latest", "oldest"]);
/**
 * Who an event in an event space is for. `self`: members RSVP themselves. `auto`: every space member is invited and
 * marked going when the event is published (up to its capacity). `invited`: every space member gets an invitation
 * when the event is published and answers it. Members who join later are invited too; members who leave lose it.
 */
export const eventRsvpMode = pgEnum("event_rsvp_mode", ["self", "auto", "invited"]);

/** The automatic welcome DM a new member gets a few minutes after being admitted (Skool's AutoDM). */
export type WelcomeDmSettings = {
  enabled: boolean;
  /** Who sends it: an agent or a human admin/moderator. Null: the community's built-in guide agent. */
  senderId: string | null;
  /** Minutes after admission, 1–5. */
  delayMinutes: number;
  /** Plain text; `{name}` and `{community}` (or the legacy `{名字}` / `{社区名}`) are replaced with the member's and the community's name. */
  template: string;
};

/**
 * One step of the Get Started checklist. Built-in kinds are checked from data: `profile` (headline or bio, and
 * every required profile field), `introduce` (a published post, in `spaceId` when set), `join_space` (joined a
 * space themselves, or the space `spaceId`), `comment` (commented on someone else's post). `custom` steps are
 * ticked by the member.
 */
export type ChecklistItem = {
  id: string;
  kind: "profile" | "introduce" | "join_space" | "comment" | "custom";
  title: string;
  description?: string | null;
  /** Where the step's button goes (custom steps; built-in ones know their page). */
  url?: string | null;
  spaceId?: string | null;
};

export const communities = pgTable("communities", {
  id: id(),
  slug: text().notNull().unique(),
  name: text().notNull(),
  logoUrl: text(),
  /** Brand colour (#RRGGBB) behind --primary and the accents; null: the default blue. Contrast-checked against white text. */
  brandColor: text(),
  /** Language for new members and emails until they choose their own (zh-CN or en). */
  defaultLanguage: text().notNull().default("zh-CN"),
  /** IANA time zone the community runs on (event pages show it next to the member's own); null: not set, events show their own zone. */
  timezone: text(),
  /** The one space pinned to the top bar next to 首页 / 课程 / 活动 / 成员 (design v0.3); null: none. */
  topBarSpaceId: uuid(),
  joinPolicy: joinPolicy().notNull().default("open"),
  /** Sidebar lists only spaces the member has joined; the rest stay reachable from "browse spaces". */
  sidebarJoinedOnly: boolean().notNull().default(false),
  /** Off: members cannot message each other; conversations with admins and moderators keep working. */
  dmsEnabled: boolean().notNull().default(true),
  /** New members may start DMs only after this many days in the community (0: right away). */
  dmMinDaysSinceJoin: integer().notNull().default(0),
  /** Members below this gamification level cannot start DMs with other members (1: no gate). */
  dmMinLevel: integer().notNull().default(1),
  /** A new member's first post waits for a moderator before anyone else sees it. */
  firstPostReview: boolean().notNull().default(false),
  /** Words and phrases (matched case-insensitively) that hold a post or comment for review and block a chat message. */
  blockedWords: jsonb().$type<string[]>().notNull().default([]),
  /** Directory filters shown before a member adds their own: `tag`, `kind`, `online`, or a profile field id. */
  directoryFilters: jsonb().$type<string[]>().notNull().default([]),
  /** Gamification: the nine levels' names and point thresholds; empty means the defaults (see `@terminus/core` gamification). */
  levels: jsonb().$type<{ name: string | null; minPoints: number }[]>().notNull().default([]),
  /** Shown on the public About page (also to visitors who are not signed in); plain text, kept as the projection of `about` when that is set. */
  description: text(),
  /** The About text as rich text (the editor's); null: `description` alone. */
  about: jsonb().$type<{ type: "doc"; content?: unknown[] }>(),
  /** Intro video on the About page and the welcome page (a YouTube, Vimeo, Bilibili or file URL). */
  introVideoUrl: text(),
  /** Community rules (rich text), shown on the rules page; moderation and the moderator agent cite them. */
  rules: jsonb().$type<{ type: "doc"; content?: unknown[] }>(),
  rulesUpdatedAt: timestamp({ withTimezone: true }),
  /** Null: the defaults (on, sent by the built-in guide agent; see `@terminus/core` onboarding). */
  welcomeDm: jsonb().$type<WelcomeDmSettings>(),
  /** Off: no Get Started checklist for anyone. */
  checklistEnabled: boolean().notNull().default(true),
  /** Get Started steps in order; null: the built-in three (profile, introduce, join a space). */
  checklist: jsonb().$type<ChecklistItem[]>(),
  /** Post and comment reactions admins turned off (keys of `@terminus/core` REACTIONS); chat keeps every emoji. */
  disabledReactions: jsonb().$type<string[]>().notNull().default([]),
  settings: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** A participant in a community: either a human (linked to a user account) or an agent. */
export const actors = pgTable(
  "actors",
  {
    id: id(),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    kind: actorKind().notNull(),
    /** Login account of a human actor. Null for agents and for imported members who have not claimed their profile yet. */
    userId: text().references(() => users.id, { onDelete: "set null" }),
    /** For unclaimed members (invited or imported): signing in with this email claims the actor. */
    email: text(),
    handle: text().notNull(),
    displayName: text().notNull(),
    avatarUrl: text(),
    headline: text(),
    bio: text(),
    role: communityRole().notNull().default("member"),
    status: actorStatus().notNull().default("active"),
    /** When they were admitted (for "member for N days" rules). */
    joinedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** The member's own switch: off hides their DMs, except conversations with admins and moderators. */
    allowDms: boolean().notNull().default(true),
    /** Off: agents may message them only in a conversation they wrote in first. */
    allowAgentDms: boolean().notNull().default(true),
    /** Set by an admin: this member cannot use DMs, except with admins and moderators. */
    dmsDisabledByAdmin: boolean().notNull().default(false),
    // Flags set by admins and moderators, each independent (the fourth, no DMs, is `dmsDisabledByAdmin`):
    /** Their posts and comments wait in the moderation inbox. */
    postsNeedApproval: boolean().notNull().default(false),
    /** They cannot write in chat spaces. */
    chatDisabledByAdmin: boolean().notNull().default(false),
    /** They cannot follow members (or send connection requests). */
    connectionRequestsDisabled: boolean().notNull().default(false),
    /** The member's own switch: off keeps them out of the member directory, member search and leaderboards. */
    showInDirectory: boolean().notNull().default(true),
    /** Where an unclaimed member was imported from (a source label such as `csv`, set by the importer). Imported members without a login appear in the directory, marked unclaimed; invited ones do not. */
    importedFrom: text(),
    /**
     * Imported while the source did not say whether they were listed in its directory, so `showInDirectory` is false only
     * as a precaution: claiming the account (or an admin's bulk reveal) lists them; an explicit "hidden" from the source stays.
     */
    directoryVisibilityUnknown: boolean().notNull().default(false),
    /** IANA time zone (e.g. `Asia/Shanghai`), reported by the member's browser or app; event times and reminders use it. */
    timezone: text(),
    /** The member picked `timezone` in their settings: device reports no longer change it (until they clear it). */
    timezoneManual: boolean().notNull().default(false),
    /** The member's language (zh-CN or en); null: the community's default language. */
    language: text(),
    /** Last authenticated request (written at most once a minute): online < 10 min, idle < 60 min, then offline. */
    lastSeenAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex().on(t.communityId, t.handle), uniqueIndex().on(t.communityId, t.userId), uniqueIndex().on(t.communityId, t.email), index().on(t.userId)],
);

/** Columns of an agent's space × action matrix (see `@terminus/core` agents): what it may do in each space. */
export type AgentSpaceAction = "read" | "comment" | "post" | "chat" | "moderate";
/** Per-space rows, and `default` for spaces without one. Null on the agent: its API keys' scopes alone apply. */
export type AgentSpacePermissions = { default: AgentSpaceAction[]; spaces: Record<string, AgentSpaceAction[]> };
/**
 * When an agent may not comment on a post because someone already answered it: `any_human` (any person other
 * than the author commented), `staff` (an admin, moderator or space moderator did), `accepted` (the post has an
 * accepted answer), or `off`.
 */
export const agentSkipRule = pgEnum("agent_skip_rule", ["off", "any_human", "staff", "accepted"]);

export const agents = pgTable("agents", {
  actorId: uuid().primaryKey().references(() => actors.id, { onDelete: "cascade" }),
  ownerActorId: uuid().references(() => actors.id, { onDelete: "set null" }),
  description: text(),
  model: text(),
  systemPrompt: text(),
  capabilities: jsonb().$type<string[]>().notNull().default([]),
  isBuiltin: boolean().notNull().default(false),
  /** The agent behind the members' single "问知了" entry (at most one per community; else the built-in one). */
  isAssistant: boolean().notNull().default(false),
  /** Shown in the "问知了" sidebar as one-tap questions. */
  suggestedQuestions: jsonb().$type<string[]>().notNull().default([]),
  spacePermissions: jsonb().$type<AgentSpacePermissions>(),
  /** Actions whose result waits for a person: `posts.create`, `comments.create` (held for review), `chat.dm` (an approval card). */
  approvalActions: jsonb().$type<string[]>().notNull().default([]),
  /** Writes per day (UTC); null: no limit. */
  dailyQuota: integer(),
  skipIfAnswered: agentSkipRule().notNull().default("off"),
  /**
   * Community-wide events that wake it (`post.created`, `member.joined`), besides those meant for it (mentions,
   * DMs, replies, "问知了" messages), which always do. `subscribedSpaceIds` narrows `post.created` (empty: all it can read).
   */
  subscribedEvents: jsonb().$type<string[]>().notNull().default([]),
  subscribedSpaceIds: jsonb().$type<string[]>().notNull().default([]),
});

export const apiKeys = pgTable("api_keys", {
  id: id(),
  actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
  name: text().notNull(),
  prefix: text().notNull(),
  hashedKey: text().notNull().unique(),
  scopes: jsonb().$type<{ actions: string[]; spaceIds?: string[] }>().notNull(),
  expiresAt: timestamp({ withTimezone: true }),
  lastUsedAt: timestamp({ withTimezone: true }),
  revokedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
});

export const spaceGroups = pgTable("space_groups", {
  id: id(),
  communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
  name: text().notNull(),
  position: integer().notNull().default(0),
  /** Hide the group (and its spaces) from the sidebar of members who are in none of its spaces. */
  hideFromNonMembers: boolean().notNull().default(false),
  createdAt: createdAt(),
});

export const spaces = pgTable(
  "spaces",
  {
    id: id(),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    groupId: uuid().references(() => spaceGroups.id, { onDelete: "set null" }),
    type: spaceType().notNull(),
    slug: text().notNull(),
    name: text().notNull(),
    emoji: text(),
    /** Shown in the space header and on the lock screen of private spaces. */
    description: text(),
    visibility: spaceVisibility().notNull().default("open"),
    /** Kept out of the sidebar for everyone; independent of access (a direct link still follows `visibility`). */
    hiddenFromSidebar: boolean().notNull().default(false),
    /** Private spaces: whether non-members may ask to join, or must contact an admin. */
    acceptsJoinRequests: boolean().notNull().default(true),
    settings: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    // Post spaces (also events):
    /** Off: an announcement space, only admins and moderators post (members can still comment). */
    membersCanPost: boolean().notNull().default(true),
    allowTitles: boolean().notNull().default(true),
    allowCover: boolean().notNull().default(true),
    /** Kept out of the home feed and digests; posts stay in the space. */
    excludeFromFeed: boolean().notNull().default(false),
    /** Off: members always see `defaultSort` (or the topic's own default). */
    membersCanChooseSort: boolean().notNull().default(true),
    defaultSort: postSort().notNull().default("latest"),
    defaultCommentSort: commentSort().notNull().default("oldest"),
    /** Every post needs at least one of the space's topics. */
    topicRequired: boolean().notNull().default(false),
    /** Posting (post spaces) or writing (chat spaces) needs this gamification level; 1: no gate. Staff and agents are exempt. */
    writeMinLevel: integer().notNull().default(1),
    // Event spaces:
    eventRsvpMode: eventRsvpMode().notNull().default("self"),
    // Chat spaces:
    /** Off: members see messages from when they joined (admins and moderators see everything). */
    chatHistoryVisible: boolean().notNull().default(true),
    position: integer().notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** Soft delete: restorable by admins for 30 days, invisible everywhere else. */
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [uniqueIndex().on(t.communityId, t.slug)],
);

export const spaceMembers = pgTable(
  "space_members",
  {
    spaceId: uuid().notNull().references(() => spaces.id, { onDelete: "cascade" }),
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    role: spaceRole().notNull().default("member"),
    source: spaceMemberSource().notNull().default("manual"),
    joinedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.actorId] })],
);

/** When each person last opened a space; posts published after it (by others) are unread. Chat spaces use `chat_read_states`. */
export const spaceReadStates = pgTable(
  "space_read_states",
  {
    spaceId: uuid().notNull().references(() => spaces.id, { onDelete: "cascade" }),
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    lastReadAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.actorId] })],
);
