import { LOCALES } from "@terminus/i18n";
import { z } from "zod";
import { NOTIFICATION_CATEGORIES, NOTIFICATION_FILTERS } from "./notification-types";
import { safeSrc } from "./richtext";

export const Uuid = z.uuid();
/**
 * An image address for an avatar, cover, logo or tag: a URL, or an uploaded file as a same-origin path (`/files/…`,
 * how imported copies are stored), so an edit can send back what it was given.
 */
export const FileUrl = z.union([
  z.url().max(2000),
  z
    .string()
    .max(2000)
    .refine((v) => (v.startsWith("/files/") || v.startsWith("/api/videos/")) && safeSrc(v) === v, "Not a usable file path"),
]);
export const RichText = z.object({ type: z.literal("doc"), content: z.array(z.unknown()).optional() });

/**
 * Makes sending something safe to retry: the first request with a key creates it, later ones by the same author return
 * what that one created and do nothing else. One key per content: changed text sent with a used key is not saved.
 */
export const ClientKey = Uuid.describe("Makes a retry safe: a random UUID per thing sent. The same key again returns what the first request created, and nothing is sent twice");

/** A time sent as ISO 8601 text (also from MCP tools, whose schemas cannot describe a Date); handlers get a Date. */
export const DateTimeInput = z.iso.datetime({ offset: true }).pipe(z.coerce.date());

export const Cursor = z.object({
  cursor: Uuid.optional().describe("Id of the last item from the previous page"),
  // Coerced so REST query strings (?limit=10) validate the same as RPC numbers.
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export const page = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), nextCursor: Uuid.nullable() });

/** A member tag as shown next to names: emoji or image icon, background colour, name. */
export const MemberTagRef = z.object({
  id: Uuid,
  name: z.string(),
  emoji: z.string().nullable(),
  imageUrl: z.string().nullable(),
  /** Background colour, `#RRGGBB`. */
  color: z.string(),
  /** Off: seen by admins only. */
  isPublic: z.boolean(),
});

export const ActorSummary = z.object({
  id: Uuid,
  kind: z.enum(["human", "agent"]),
  handle: z.string(),
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
  headline: z.string().nullable(),
  /** Member tags shown next to the name (public ones; admins also see admin-only ones). */
  tags: z.array(MemberTagRef).optional(),
  /** Gamification level (1–9), shown at the bottom-right of the avatar; null for agents, which never earn points. */
  level: z.number().int().nullable().optional(),
  /** Community role; human admins and moderators cannot be blocked, so clients hide Block for them. */
  role: z.enum(["admin", "moderator", "member"]).optional(),
  /** True for a person imported from another platform who has not signed in yet: clients mark them "Unclaimed", with no presence and no DM button. */
  unclaimed: z.boolean().optional(),
});

export const ProfileFieldType = z.enum(["short_text", "long_text", "dropdown", "link", "number", "multi_select", "location", "headline"]);

export const LocationValue = z.object({
  label: z.string().max(255),
  /** Coordinates for "near me"; both or neither. */
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
});

/** Text (short, long, link, headline, dropdown), a number, the options of a multi-select, or a location. */
export const ProfileFieldValue = z.union([z.string(), z.number(), z.array(z.string()), LocationValue]);

/** A value to write; null (or empty) clears it. Checked against the field's type. */
export const ProfileFieldInput = z.object({ fieldId: Uuid, value: ProfileFieldValue.nullable() });

export const ProfileField = z.object({
  id: Uuid,
  type: ProfileFieldType,
  label: z.string(),
  description: z.string().nullable(),
  /** Choices of dropdown and multi-select fields. */
  options: z.array(z.string()),
  required: z.boolean(),
  /** Asked on the sign-up form and in onboarding. */
  onSignup: z.boolean(),
  /** Off: only admins fill it in. */
  memberEditable: z.boolean(),
  /** Seen only by admins and the member; never returned to agents. */
  adminOnly: z.boolean(),
  showOnProfile: z.boolean(),
  position: z.number().int(),
});

/** Languages the apps and emails come in (BCP 47): @terminus/i18n LOCALES. */
export const CommunityLanguage = z.enum(LOCALES);
export type Language = z.infer<typeof CommunityLanguage>;

export const Me = ActorSummary.extend({
  role: z.enum(["admin", "moderator", "member"]),
  /** `pending`: signed up, waiting for join approval (or for an invite link to be accepted). */
  status: z.enum(["active", "pending"]),
  communityId: Uuid,
  /** The community this session works in; `timezone`: the community's IANA time zone (null: not set). */
  community: z.object({ id: Uuid, slug: z.string(), name: z.string(), timezone: z.string().nullable() }),
  /** IANA time zone the apps reported or the member picked (null until either); event times and reminders use it. */
  timezone: z.string().nullable(),
  /** The language to show: the member's own, else the community's default. */
  language: CommunityLanguage,
  /** The language the member picked themselves (null: none; the apps then follow the browser or device). */
  memberLanguage: CommunityLanguage.nullable(),
});

/** A community I belong to, as the community switcher lists it. */
export const MyCommunity = z.object({
  id: Uuid,
  slug: z.string(),
  name: z.string(),
  logoUrl: z.string().nullable(),
  actorId: Uuid,
  role: z.enum(["admin", "moderator", "member"]),
  status: z.enum(["active", "pending"]),
  /** Something new in a space I can read since I last looked. */
  hasUnread: z.boolean(),
});

/** Before deleting my account: the email to type again, and the communities I must first give another admin. */
export const AccountDeletionCheck = z.object({
  email: z.string(),
  /** Communities where I am the only active admin: deletion is refused until someone else is made admin. */
  soleAdminOf: z.array(z.object({ id: Uuid, name: z.string() })),
});

/** The community a session works in after switching or joining, and who I am there. */
export const ActiveCommunity = z.object({
  activeCommunityId: Uuid,
  actorId: Uuid,
  role: z.enum(["admin", "moderator", "member"]),
  status: z.enum(["active", "pending"]),
});

export const SpaceVisibility = z.enum(["open", "private", "secret"]);
export const SpaceType = z.enum(["posts", "chat", "events", "course", "images", "members"]);

/** Popular = most comments; likes = most reactions; activity = latest comment; top_7d / top_30d = most likes + comments in that window. */
export const PostSort = z.enum(["latest", "oldest", "popular", "likes", "activity", "alphabetical", "top_7d", "top_30d"]);
export const SavedKind = z.enum(["post", "comment", "event", "lesson", "message"]);
export const SavedItem = z.object({
  id: Uuid,
  kind: SavedKind,
  /** The saved post, comment, event (its post id), lesson or chat message. */
  subjectId: Uuid,
  /**
   * The post's or event's title; for a comment the post it is under; for a lesson its title; for a chat message its
   * conversation (the chat space's name, a group DM's name, or the other people's names).
   */
  title: z.string(),
  excerpt: z.string(),
  /** Author of the saved post, comment, event or message; null for lessons. */
  author: ActorSummary.nullable(),
  /** Where it lives: the space, or the course for a lesson; null for a message in a DM or group DM. */
  spaceId: Uuid.nullable(),
  spaceName: z.string().nullable(),
  /** The post to open (a comment's post, an event's post); null for a lesson or message. */
  postId: Uuid.nullable(),
  courseId: Uuid.nullable(),
  /** Messages: the conversation to open. */
  roomId: Uuid.nullable(),
  /** Messages: the thread to open (the reply's top-level message, or the message itself when it has replies). */
  threadId: Uuid.nullable(),
  /** Events: when it starts. */
  startsAt: z.date().nullable(),
  createdAt: z.date(),
});

export const CommentSort = z.enum(["latest", "oldest"]);

export const PostSettings = z.object({
  /** Off: an announcement space; only admins and moderators post (members can still comment). */
  membersCanPost: z.boolean(),
  allowTitles: z.boolean(),
  /** Cover image URL on posts. */
  allowCover: z.boolean(),
  /** Kept out of the home feed and digests. */
  excludeFromFeed: z.boolean(),
  /** Off: members always get the default sort (or the topic's). */
  membersCanChooseSort: z.boolean(),
  defaultSort: PostSort,
  defaultCommentSort: CommentSort,
  /** Every post needs one of the space's topics. */
  topicRequired: z.boolean(),
});

export const ChatSettings = z.object({
  /** Off: new members see messages from when they joined (admins and moderators see everything). */
  historyVisibleToNewMembers: z.boolean(),
});

export const SpaceInfo = z.object({
  id: Uuid,
  groupId: Uuid.nullable(),
  type: SpaceType,
  slug: z.string(),
  name: z.string(),
  emoji: z.string().nullable(),
  /** Shown in the space header and on a private space's lock screen. */
  description: z.string().nullable(),
  visibility: SpaceVisibility,
  /** Not listed in the sidebar for anyone; access is unchanged. */
  hiddenFromSidebar: z.boolean(),
  /** Private spaces: non-members may ask to join (otherwise they contact an admin). */
  acceptsJoinRequests: z.boolean(),
  position: z.number().int(),
  /** Posting (post spaces) or writing (chat spaces) unlocks at this gamification level; 1: everyone. Staff and agents are exempt. */
  writeMinLevel: z.number().int(),
  postSettings: PostSettings,
  chatSettings: ChatSettings,
  eventSettings: z.object({ rsvpMode: z.enum(["self", "auto", "invited"]) }),
});

export const Space = SpaceInfo.extend({
  isMember: z.boolean(),
  /** Whether the sidebar lists it (hidden spaces, hidden groups and the joined-only setting are applied). */
  inSidebar: z.boolean(),
  /** New posts (or chat messages) from others since the viewer last opened it, capped at 99. */
  unreadCount: z.number().int(),
});

export const SpaceGroup = z.object({
  id: Uuid,
  name: z.string(),
  position: z.number().int(),
  /** Hidden from the sidebar of members who are in none of its spaces. */
  hideFromNonMembers: z.boolean(),
});

export const SidebarGroup = SpaceGroup.extend({ inSidebar: z.boolean() });

export const ReactionSummary = z.object({ emoji: z.string(), count: z.number().int(), reactedByMe: z.boolean() });
/** A post's reactions. While its likes are hidden from the viewer: only their own, with a null count. */
export const PostReaction = ReactionSummary.extend({ count: z.number().int().nullable() });

export const SpaceJoinRequest = z.object({
  id: Uuid,
  spaceId: Uuid,
  status: z.enum(["pending", "approved", "rejected"]),
  message: z.string().nullable(),
  reviewNote: z.string().nullable(),
  reviewedAt: z.date().nullable(),
  /** After a rejection: when the member may ask again (null = not allowed). */
  reapplyAfter: z.date().nullable(),
  createdAt: z.date(),
});

export const SpaceDetail = SpaceInfo.extend({
  isMember: z.boolean(),
  memberRole: z.enum(["admin", "moderator", "member"]).nullable(),
  canView: z.boolean(),
  canWrite: z.boolean(),
  /** Can start a post here (announcement spaces: moderators only). */
  canPost: z.boolean(),
  /** Moderates posts here: pin, move, change author, topics, drafts and scheduling. */
  canModerate: z.boolean(),
  memberCount: z.number().int(),
  /** Set for non-members of a private space: what the lock screen offers. */
  lock: z
    .object({
      joinMode: z.enum(["request", "contact_admin"]),
      request: SpaceJoinRequest.nullable(),
      /** Space admins (or community admins) to contact. */
      contacts: z.array(ActorSummary),
    })
    .nullable(),
  /** Set when the viewer could write here but their level is too low yet ("Unlocks at level 3"). */
  levelLock: z.object({ requiredLevel: z.number().int(), level: z.number().int() }).nullable(),
});

export const DeletedSpace = SpaceInfo.extend({ deletedAt: z.date(), restorableUntil: z.date() });

export const TopicRef = z.object({ id: Uuid, name: z.string() });

export const Topic = z.object({
  id: Uuid,
  spaceId: Uuid,
  name: z.string(),
  position: z.number().int(),
  /** Only admins and moderators can put posts in it. */
  adminOnly: z.boolean(),
  /** Sort when filtering by this topic; null uses the space's. */
  defaultSort: PostSort.nullable(),
  postCount: z.number().int(),
});

/** A poll in a post (up to 5 options, single choice). Counts are null when the viewer may not see results. */
export const Poll = z.object({
  question: z.string(),
  closesAt: z.date().nullable(),
  closed: z.boolean(),
  /** Off: only the creator, admins and moderators see the counts. */
  membersSeeResults: z.boolean(),
  canSeeResults: z.boolean(),
  /** The creator and the space's admins and moderators: voters per option, CSV export. */
  canSeeVoters: z.boolean(),
  canEdit: z.boolean(),
  /** Someone voted: the options can no longer change. */
  optionsLocked: z.boolean(),
  totalVotes: z.number().int().nullable(),
  options: z.array(z.object({ id: Uuid, label: z.string(), votes: z.number().int().nullable() })),
  /** The viewer's vote; `undoUntil` is set while it can still be taken back. */
  myVote: z.object({ optionId: Uuid, votedAt: z.date(), undoUntil: z.date().nullable() }).nullable(),
});

export const PollInput = z.object({
  question: z.string().trim().min(1).max(300),
  options: z.array(z.string().trim().min(1).max(100)).min(2).max(5),
  /** Optional deadline (future): the poll closes then and its creator is told. */
  closesAt: DateTimeInput.nullable().optional(),
  membersSeeResults: z.boolean().optional(),
});

export const EventRsvpStatus = z.enum(["going", "not_going", "waitlist"]);
export const EventLocationType = z.enum(["in_person", "online", "tbd"]);
const EventLocation = z.object({ type: EventLocationType, address: z.string().nullable(), url: z.string().nullable(), urlHidden: z.boolean() });

/**
 * Who has been replying under a post, for its card in a list. Only replies this viewer could read under the post: never
 * deleted or held ones, a blocked person's, or a hidden post author's own.
 */
export const Discussion = z.object({
  /** At most three people, the latest to reply first. */
  people: z.array(ActorSummary).min(1).max(3),
  lastReply: z.object({ author: ActorSummary, excerpt: z.string(), createdAt: z.date() }),
});

export const Post = z.object({
  id: Uuid,
  spaceId: Uuid,
  slug: z.string(),
  title: z.string().nullable(),
  body: RichText,
  bodyText: z.string(),
  coverUrl: z.string().nullable(),
  /** Null: the author is hidden (`authorHidden`) and the viewer is neither the author nor someone who moderates the space. */
  author: ActorSummary.nullable(),
  /** The agent that posted for the author; null as well while the author is hidden from the viewer. */
  viaAgent: ActorSummary.nullable(),
  /** draft, scheduled and held (pending review, rejected) posts are seen only by their author and moderators. */
  status: z.enum(["draft", "scheduled", "pending", "published", "rejected"]),
  /** For scheduled posts: when they will be published. */
  publishedAt: z.date().nullable(),
  createdAt: z.date(),
  lastActivityAt: z.date(),
  /** Pinned to the top of its space. */
  pinnedAt: z.date().nullable(),
  /** Pinned to the sidebar's trending list. */
  featuredAt: z.date().nullable(),
  /** Closed: existing comments stay, under a banner; no new ones. */
  commentsClosed: z.boolean(),
  /** Comment section hidden from members (commentCount is 0 for them). */
  commentsHidden: z.boolean(),
  /** Hidden from members: the likes, or the author and time. What the viewer may not see is null in this post. */
  likesHidden: z.boolean(),
  authorHidden: z.boolean(),
  excludeFromFeed: z.boolean(),
  /** The comment marked as the answer (by the author or a moderator). */
  acceptedCommentId: Uuid.nullable(),
  topics: z.array(TopicRef),
  /** Sent in lists of posts (a space, the home feed, Saved). Null or absent: no reply to show. */
  discussion: Discussion.nullable().optional(),
  commentCount: z.number().int(),
  /** All reactions on the post. Null: hidden (`likesHidden`) from the viewer, which is not the same as none. */
  likeCount: z.number().int().nullable(),
  reactions: z.array(PostReaction),
  poll: Poll.nullable(),
  /** Event details for event posts. */
  event: z.object({ startsAt: z.date(), endsAt: z.date(), timezone: z.string(), location: EventLocation, rsvp: EventRsvpStatus.nullable() }).nullable(),
  /** An AI summary is offered: the body is over 3,000 characters or it has at least 5 comments members can see. */
  summaryAvailable: z.boolean(),
  bookmarked: z.boolean(),
  /** The viewer hears about every new comment (authors follow their own posts). */
  following: z.boolean(),
  /** The viewer may edit it (author, or moderator). */
  canEdit: z.boolean(),
  /** The viewer moderates its space (people only). */
  canModerate: z.boolean(),
  /** Held posts: why, and the moderator's note when rejected (for the author's banner). */
  review: z
    .object({ id: Uuid, status: z.enum(["pending", "approved", "rejected"]), reasons: z.array(z.enum(["first_post", "flagged_member", "keyword", "agent_approval"])), note: z.string().nullable() })
    .nullable(),
});

export const PostSuggestion = z.object({
  id: Uuid,
  post: z.object({ id: Uuid, spaceId: Uuid, title: z.string().nullable(), excerpt: z.string() }),
  kind: z.enum(["topics", "title"]),
  title: z.string().nullable(),
  topics: z.array(TopicRef),
  reason: z.string().nullable(),
  status: z.enum(["pending", "accepted", "dismissed"]),
  suggestedBy: ActorSummary,
  viaAgent: ActorSummary.nullable(),
  reviewedBy: ActorSummary.nullable(),
  reviewedAt: z.date().nullable(),
  createdAt: z.date(),
});

export const Comment = z.object({
  id: Uuid,
  postId: Uuid,
  parentId: Uuid.nullable(),
  body: RichText,
  bodyText: z.string(),
  /** Null only on a deleted comment kept as a placeholder (it still has replies). */
  author: ActorSummary.nullable(),
  viaAgent: ActorSummary.nullable(),
  createdAt: z.date(),
  /** Set when its author changed the text ("Edited"). */
  editedAt: z.date().nullable(),
  /** Deleted, shown as "This comment was deleted" because replies hang under it; body and author are empty. */
  deleted: z.boolean(),
  reactions: z.array(ReactionSummary),
  /** The viewer saved it. */
  bookmarked: z.boolean(),
  /** pending / rejected: held for review, shown only to its author. */
  status: z.enum(["published", "pending", "rejected"]),
  /** The viewer wrote it (edit) / wrote it or moderates the space (delete). */
  canEdit: z.boolean(),
  canDelete: z.boolean(),
});

export const NotificationCategory = z.enum(NOTIFICATION_CATEGORIES);
/** Notification center tabs; `all` shows everything. */
export const NotificationTab = z.enum(["inbox", "content", "mentions", "following", "moderation", "all"]);

/** Notification center filter chips: All / Mentions / Comments / Replies / Likes / Events / Messages (labels in NOTIFICATION_FILTER_LABELS). */
export const NotificationFilter = z.enum(NOTIFICATION_FILTERS);

/** What a notification is about, inline in the list: the post's title and an excerpt of the post, comment or message. */
export const NotificationPreview = z.object({
  /** The post (or event, whose id is its post's) the notification leads to; null for chat messages. */
  postId: Uuid.nullable(),
  /** The post's title; null for untitled posts and messages. */
  postTitle: z.string().nullable(),
  /** About 140 characters of the comment or message, or of the post's text when the subject is the post. */
  excerpt: z.string().nullable(),
});

export const Notification = z.object({
  id: Uuid,
  type: z.string(),
  category: NotificationCategory,
  /** The filter chip it shows under besides All; null: All only (system, moderation, new posts…). */
  filter: NotificationFilter.exclude(["all"]).nullable(),
  /** Who did it; `actor.kind` (human / agent) picks the avatar badge. Null for system notifications. */
  actor: ActorSummary.nullable(),
  subjectType: z.string(),
  subjectId: Uuid,
  /** Null when the subject is not a post, comment, event or message, or is gone. */
  preview: NotificationPreview.nullable(),
  data: z.record(z.string(), z.unknown()),
  readAt: z.date().nullable(),
  createdAt: z.date(),
});

/** Unread in-app notifications per filter chip. */
export const NotificationFilterCounts = z.object({
  all: z.number().int(),
  mentions: z.number().int(),
  comments: z.number().int(),
  replies: z.number().int(),
  reactions: z.number().int(),
  events: z.number().int(),
  messages: z.number().int(),
});

export const JoinPolicy = z.enum(["open", "approval", "invite"]);

export const JoinQuestion = z.object({
  id: Uuid,
  kind: z.enum(["text", "choice", "email"]),
  prompt: z.string(),
  options: z.array(z.string()),
  required: z.boolean(),
});

export const JoinAnswer = z.object({ questionId: Uuid, prompt: z.string(), answer: z.string() });

export const JoinRequest = z.object({
  id: Uuid,
  status: z.enum(["pending", "approved", "rejected"]),
  answers: z.array(JoinAnswer),
  reviewNote: z.string().nullable(),
  reviewedAt: z.date().nullable(),
  /** After a rejection: when the applicant may apply again (null = not allowed). */
  reapplyAfter: z.date().nullable(),
  createdAt: z.date(),
});

export const JoinStatus = z.object({
  policy: JoinPolicy,
  memberStatus: z.enum(["active", "pending"]),
  questions: z.array(JoinQuestion),
  /** Profile fields asked on the sign-up form, with what the applicant already filled in. */
  profileFields: z.array(
    ProfileField.pick({ id: true, type: true, label: true, description: true, options: true, required: true }).extend({ value: ProfileFieldValue.nullable() }),
  ),
  request: JoinRequest.nullable(),
});

export const JoinRequestForReview = JoinRequest.extend({
  applicant: ActorSummary,
  suggestion: z
    .object({ verdict: z.enum(["approve", "reject"]), reason: z.string(), at: z.string(), by: ActorSummary.nullable() })
    .nullable(),
  reviewedBy: ActorSummary.nullable(),
});

export const AccessGrantSource = z.enum(["manual", "default", "invite", "import", "paywall", "self", "purchase"]);

/** Bundles spaces on top of their own visibility; grants no roles. */
export const AccessGroup = z.object({
  id: Uuid,
  name: z.string(),
  description: z.string().nullable(),
  /** Newly admitted members join default groups. */
  isDefault: z.boolean(),
  /** Static: these spaces only. */
  spaceIds: z.array(Uuid),
  /** Dynamic: every space in these groups, including ones added later. */
  spaceGroupIds: z.array(Uuid),
  memberCount: z.number().int(),
  createdAt: z.date(),
});

export const AccessGroupMember = z.object({ actor: ActorSummary, source: AccessGrantSource, addedAt: z.date() });

export const SpaceRef = z.object({ id: Uuid, name: z.string(), emoji: z.string().nullable(), visibility: SpaceVisibility });

export const MemberAccess = z.object({
  actor: ActorSummary,
  spaces: z.array(
    z.object({
      space: SpaceRef,
      /** manual: joined or added by hand (can leave); access_group: held through a group (cannot leave); import: migrated. */
      source: z.enum(["manual", "access_group", "import"]),
      joinedAt: z.date(),
      /** Access groups currently granting this space. */
      accessGroups: z.array(z.object({ id: Uuid, name: z.string() })),
      canLeave: z.boolean(),
    }),
  ),
  accessGroups: z.array(z.object({ id: Uuid, name: z.string(), source: AccessGrantSource, addedAt: z.date() })),
  /** Gained and lost access, newest first (last 50 changes). */
  history: z.array(
    z.object({
      id: Uuid,
      action: z.string(),
      at: z.date(),
      by: ActorSummary.nullable(),
      viaAgent: ActorSummary.nullable(),
      accessGroup: z.object({ id: Uuid, name: z.string() }).nullable(),
      gained: z.array(SpaceRef),
      lost: z.array(SpaceRef),
    }),
  ),
});

/** invited: added by an admin, not signed in yet; pending: answering join questions or awaiting approval. */
export const MemberState = z.enum(["invited", "pending", "active", "banned", "deactivated"]);

/** Four independent restrictions on a member ("flag"). */
export const MemberRestrictions = z.object({
  /** Their posts and comments wait in the moderation inbox. */
  postsNeedApproval: z.boolean(),
  /** No DMs (conversations with admins and moderators keep working). */
  dmsDisabled: z.boolean(),
  /** No writing in chat spaces. */
  chatDisabled: z.boolean(),
  /** No follow or connection requests (stored; enforced once connections exist). */
  connectionRequestsDisabled: z.boolean(),
});

export const MemberListItem = z.object({
  actor: ActorSummary,
  email: z.string().nullable(),
  role: z.enum(["admin", "moderator", "member"]),
  state: MemberState,
  /** An admin turned DMs off for this member. */
  dmsDisabled: z.boolean(),
  restrictions: MemberRestrictions,
  createdAt: z.date(),
});

export const InviteLink = z.object({
  id: Uuid,
  /** Goes into the link: /invite/{token}. */
  token: z.string(),
  label: z.string().nullable(),
  /** Only an account with this email may use the link (waitlist invitations); null: anyone with the link. */
  email: z.string().nullable(),
  accessGroups: z.array(z.object({ id: Uuid, name: z.string() })),
  /** Member tags everyone who joins through the link gets. */
  tags: z.array(z.object({ id: Uuid, name: z.string(), emoji: z.string().nullable() })),
  expiresAt: z.date().nullable(),
  maxUses: z.number().int().nullable(),
  useCount: z.number().int(),
  revokedAt: z.date().nullable(),
  /** Why the link no longer works, or null while it does. */
  problem: z.enum(["revoked", "expired", "used_up"]).nullable(),
  createdBy: ActorSummary.nullable(),
  createdAt: z.date(),
});

export const SpaceJoinRequestForReview = SpaceJoinRequest.extend({
  space: SpaceRef,
  requester: ActorSummary,
  reviewedBy: ActorSummary.nullable(),
});

export const SpaceMember = z.object({
  actor: ActorSummary,
  role: z.enum(["admin", "moderator", "member"]),
  source: z.enum(["manual", "access_group", "import"]),
  joinedAt: z.date(),
});

/** Why a DM cannot be sent (see core dm-safety): blocks, DM switches, agents not invited, new members. */
export const DmRestriction = z.enum([
  "blocked_by_you",
  "blocked_you",
  "dms_off",
  "their_dms_off",
  "community_dms_off",
  "dms_disabled",
  "agent_not_invited",
  "too_new",
  "chat_disabled",
  "level_too_low",
  "recipient_unclaimed",
]);

export const ConversationKind = z.enum(["space", "dm", "group"]);

export const Conversation = z.object({
  id: Uuid,
  /** space: a chat space's room; dm: two people; group: a group DM. */
  kind: ConversationKind,
  /** Group DMs may be named. */
  title: z.string().nullable(),
  space: SpaceRef.nullable(),
  /** DMs and group DMs: everyone in it, the viewer included. Empty for chat spaces. */
  participants: z.array(
    ActorSummary.extend({
      role: z.enum(["admin", "member"]),
      /** A community admin or moderator (cannot be blocked; reachable when DMs are off). */
      staff: z.boolean(),
    }),
  ),
  lastMessage: z.object({ id: Uuid, author: ActorSummary, excerpt: z.string(), createdAt: z.date() }).nullable(),
  lastMessageAt: z.date().nullable(),
  unreadCount: z.number().int(),
  /** This participant muted the DM or group DM; row unread state is still preserved. */
  muted: z.boolean(),
  /** Kept at the top of the inbox until read (the automatic welcome DM). */
  pinned: z.boolean(),
  canWrite: z.boolean(),
  /** Deletes others' messages and pins (chat spaces: admins and moderators). */
  canModerate: z.boolean(),
  /** DMs: why the viewer cannot write here. */
  restriction: DmRestriction.nullable(),
  /** With `level_too_low`: the level that unlocks writing here. */
  requiredLevel: z.number().int().nullable(),
  createdAt: z.date(),
});

export const ChatMessage = z.object({
  id: Uuid,
  roomId: Uuid,
  /** Thread replies point at the top-level message. */
  parentId: Uuid.nullable(),
  body: RichText,
  bodyText: z.string(),
  /** Deleted messages that started a thread keep their place, without content. */
  deleted: z.boolean(),
  author: ActorSummary,
  viaAgent: ActorSummary.nullable(),
  createdAt: z.date(),
  editedAt: z.date().nullable(),
  pinnedAt: z.date().nullable(),
  replyCount: z.number().int(),
  lastReplyAt: z.date().nullable(),
  reactions: z.array(ReactionSummary),
  canEdit: z.boolean(),
  canDelete: z.boolean(),
  /** The viewer saved it. */
  bookmarked: z.boolean(),
});

/**
 * A thread in the viewer's cross-room thread inbox: one they started, replied in, were @mentioned in, or followed,
 * in a conversation they can still read.
 */
export const ChatThread = z.object({
  /** The thread's top-level message (its id is the thread's id). */
  root: ChatMessage,
  conversation: Conversation,
  replyCount: z.number().int(),
  lastReply: z.object({ id: Uuid, author: ActorSummary, excerpt: z.string(), createdAt: z.date() }),
  /** Replies by others after the viewer last read the thread. */
  unreadCount: z.number().int(),
});

/**
 * A live update on the app's one stream; clients refetch what it touches. `post.created`: a post was published in a
 * space the viewer can read (bump that space's unread count; `actorId` is the author, or null when they are hidden,
 * and `roomId` repeats the space id for older clients). Clients ignore types they do not know.
 */
export const ChatEvent = z.object({
  type: z.enum(["message.created", "message.updated", "message.deleted", "reaction", "read", "room.updated", "typing", "post.created"]),
  roomId: Uuid,
  actorId: Uuid.nullable(),
  messageId: Uuid.optional(),
  parentId: Uuid.nullable().optional(),
  spaceId: Uuid.optional(),
  postId: Uuid.optional(),
});

/** Someone to message, and why the viewer could not start a DM with them (a hint for pickers). */
export const ChatRecipient = ActorSummary.extend({ restriction: DmRestriction.nullable() });

export const DmSettings = z.object({
  /** Off: DMs are hidden, except conversations with admins and moderators. */
  allowDms: z.boolean(),
  /** Off: agents may message me only where I wrote first. */
  allowAgentDms: z.boolean(),
  /** An admin turned DMs off for me. */
  disabledByAdmin: z.boolean(),
  blockedCount: z.number().int(),
  joinedAt: z.date(),
  community: z.object({ dmsEnabled: z.boolean(), dmMinDaysSinceJoin: z.number().int(), dmMinLevel: z.number().int() }),
  /** Why I cannot start DMs with members right now, if I cannot. */
  restriction: DmRestriction.nullable(),
});

export const ReportSubject = z.enum(["message", "post", "comment", "member"]);
export const ReportReason = z.enum(["harassment", "spam", "guidelines", "other"]);
export const ReportStatus = z.enum(["open", "resolved", "dismissed"]);
/** remove: hide the content (restorable); warn; flag (posts need approval); ban (admins). */
export const ModerationAction = z.enum(["remove", "warn", "flag", "ban"]);
export const RiskLevel = z.enum(["low", "medium", "high"]);

export const Report = z.object({
  id: Uuid,
  subjectType: ReportSubject,
  subjectId: Uuid,
  reason: ReportReason,
  note: z.string().nullable(),
  status: ReportStatus,
  reporter: ActorSummary,
  /** Whose content (or who) was reported. */
  subjectActor: ActorSummary.nullable(),
  /** What was reported, as the reporter saw it (for reviewers only; empty for the reporter). */
  snapshot: z.record(z.string(), z.unknown()),
  reviewedBy: ActorSummary.nullable(),
  reviewedAt: z.date().nullable(),
  reviewNote: z.string().nullable(),
  /** Approval cards from agents: the recommended action and how risky the agent thinks this is. */
  suggestedAction: ModerationAction.nullable(),
  risk: RiskLevel.nullable(),
  /** What the reviewer did when resolving it (reviewers only). */
  actionTaken: ModerationAction.nullable(),
  createdAt: z.date(),
});

export const ReviewReason = z.enum(["first_post", "flagged_member", "keyword", "agent_approval"]);
export const ReviewStatus = z.enum(["pending", "approved", "rejected"]);

/** A post or comment held for review. */
export const ContentReview = z.object({
  id: Uuid,
  subjectType: z.enum(["post", "comment"]),
  subjectId: Uuid,
  /** The held content as it reads now (`postId` is the post itself, or the post commented on). */
  content: z.object({ postId: Uuid, spaceId: Uuid, title: z.string().nullable(), excerpt: z.string(), deleted: z.boolean() }).nullable(),
  author: ActorSummary,
  reasons: z.array(ReviewReason),
  matchedWords: z.array(z.string()),
  status: ReviewStatus,
  /** Shown to the author when rejected. */
  note: z.string().nullable(),
  reviewedBy: ActorSummary.nullable(),
  reviewedAt: z.date().nullable(),
  createdAt: z.date(),
});

export const InboxItem = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("review"), review: ContentReview }),
  z.object({ kind: z.literal("report"), report: Report }),
]);

export const ModerationLogEntry = z.object({
  id: Uuid,
  /** e.g. reviews.approve, reviews.reject, reports.resolve, reports.dismiss, content.remove, content.restore, members.warn, members.restrict, members.ban, members.unban, moderation.undo, moderation.settings. */
  action: z.string(),
  subjectType: z.string(),
  subjectId: Uuid,
  actor: ActorSummary,
  viaAgent: ActorSummary.nullable(),
  /** The member the decision is about. */
  target: ActorSummary.nullable(),
  note: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
  /** Posts, comments and messages this decision hid. */
  removedCount: z.number().int(),
  canUndo: z.boolean(),
  /** The hidden content can be brought back while the decision stands. */
  canRestore: z.boolean(),
  undoneAt: z.date().nullable(),
  undoneBy: ActorSummary.nullable(),
  createdAt: z.date(),
});

export const ModerationSettings = z.object({
  /** A new member's first post waits for review. */
  firstPostReview: z.boolean(),
  /** Case-insensitive; posts and comments containing one are held for review, chat messages are refused. */
  blockedWords: z.array(z.string()),
});

export const MemberModeration = z.object({
  actor: ActorSummary,
  role: z.enum(["admin", "moderator", "member"]),
  state: MemberState,
  joinedAt: z.date(),
  restrictions: MemberRestrictions,
  /** What deleting their recent content (when banning) would hide. */
  recent: z.object({ days: z.number().int(), posts: z.number().int(), comments: z.number().int(), messages: z.number().int() }),
  reports: z.object({ open: z.number().int(), upheld: z.number().int(), total: z.number().int(), byAgents: z.number().int() }),
});

export const RiskyMember = z.object({
  actor: ActorSummary,
  joinedAt: z.date(),
  /** Joined in the last 7 days. */
  isNew: z.boolean(),
  signals: z.object({
    openReports: z.number().int(),
    upheldReports: z.number().int(),
    rejectedContent: z.number().int(),
    filteredContent: z.number().int(),
    postsLastDay: z.number().int(),
  }),
  /** A sort key from the signals, not a verdict. */
  score: z.number(),
  restrictions: MemberRestrictions,
});

// --- Notification preferences and digests ---------------------------------------------------------

export const NotificationChannels = z.object({ inApp: z.boolean(), email: z.boolean(), push: z.boolean() });
const ChannelPatch = NotificationChannels.partial();

const CategoryRow = NotificationChannels.extend({
  category: NotificationCategory,
  /** System notifications: in-app and email cannot be turned off. */
  mandatory: z.boolean(),
  /** Set explicitly (by the member, or for defaults by an admin) rather than inherited. */
  custom: z.boolean(),
});
const SpaceRow = NotificationChannels.extend({
  spaceId: Uuid,
  name: z.string(),
  emoji: z.string().nullable(),
  groupId: Uuid.nullable(),
  custom: z.boolean(),
});
const SpaceGroupRef = z.object({ id: Uuid, name: z.string() });

/** The member's matrix: rows are categories and joined post spaces (new posts), columns in-app / email / push. */
export const NotificationPreferences = z.object({
  allOff: z.boolean(),
  emailUnsubscribed: z.boolean(),
  dailySummary: z.boolean(),
  weeklyDigest: z.boolean(),
  categories: z.array(CategoryRow),
  spaces: z.array(SpaceRow),
  spaceGroups: z.array(SpaceGroupRef),
});

export const UpdateNotificationPreferences = z.object({
  /** Turn everything off (system notifications still arrive in-app and by email). */
  allOff: z.boolean().optional(),
  emailUnsubscribed: z.boolean().optional(),
  dailySummary: z.boolean().optional(),
  weeklyDigest: z.boolean().optional(),
  categories: z.array(ChannelPatch.extend({ category: NotificationCategory })).max(20).optional(),
  spaces: z.array(ChannelPatch.extend({ spaceId: Uuid })).max(500).optional(),
  /** One setting for every joined space, or for those of one space group. */
  applyToSpaces: NotificationChannels.extend({ spaceGroupId: Uuid.optional() }).optional(),
});

/** Community defaults: used for new members and anyone who never chose (or was reset). `new_posts` is the default for every space. */
export const NotificationDefaults = z.object({ categories: z.array(CategoryRow), spaces: z.array(SpaceRow), spaceGroups: z.array(SpaceGroupRef) });

export const DigestSections = z.object({ hotPosts: z.boolean(), hotComments: z.boolean(), events: z.boolean(), newMembers: z.boolean(), stats: z.boolean() });
export const DigestRules = z.object({ commentWeight: z.number(), likeWeight: z.number(), pinnedBoost: z.number(), minNewPosts: z.number() });

export const DigestSettings = z.object({
  enabled: z.boolean(),
  title: z.string(),
  intro: z.string(),
  /** Who wrote the intro (a person, or a summarizer agent). */
  introBy: ActorSummary.nullable(),
  sections: DigestSections,
  rules: DigestRules,
});

const DigestPost = z.object({
  id: Uuid,
  title: z.string().nullable(),
  excerpt: z.string(),
  spaceId: Uuid,
  spaceName: z.string(),
  author: ActorSummary.nullable(),
  publishedAt: z.date(),
  comments: z.number().int(),
  /** Null: the post's likes are hidden from this member. */
  likes: z.number().int().nullable(),
  pinned: z.boolean(),
  /** commentWeight × comments + likeWeight × likes (+ pinnedBoost when pinned), of what the member may see. */
  score: z.number(),
});

/** A member's weekly digest; `skipped` says why it would not be sent (e.g. fewer than 2 new posts). Disabled sections are null. */
export const WeeklyDigest = z.object({
  period: z.string(),
  since: z.date(),
  until: z.date(),
  title: z.string(),
  intro: z.string(),
  introBy: ActorSummary.nullable(),
  rules: DigestRules,
  skipped: z.string().nullable(),
  newPostCount: z.number().int(),
  hotPosts: z.array(DigestPost).nullable(),
  hotComments: z
    .array(z.object({ id: Uuid, postId: Uuid, postTitle: z.string().nullable(), excerpt: z.string(), author: ActorSummary.nullable(), likes: z.number().int(), score: z.number() }))
    .nullable(),
  /** Upcoming events (next 14 days) in the member's event spaces, soonest first. */
  events: z.array(z.lazy(() => DigestEvent)).nullable(),
  newMembers: z.object({ count: z.number().int(), people: z.array(ActorSummary) }).nullable(),
  stats: z.object({ newPosts: z.number().int(), newComments: z.number().int(), newMembers: z.number().int() }).nullable(),
});

// --- Members: tags, profiles, directory ------------------------------------------------------------

export const MemberTag = MemberTagRef.extend({ position: z.number().int(), memberCount: z.number().int() });

export const MemberTagInput = z.object({
  name: z.string().trim().min(1).max(60),
  emoji: z.string().max(16).nullable().optional(),
  imageUrl: FileUrl.nullable().optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  isPublic: z.boolean().optional(),
});

export const ProfileFieldSettings = z.object({
  label: z.string().trim().min(1).max(100),
  description: z.string().max(500).nullable().optional(),
  options: z.array(z.string().max(100)).max(50).optional(),
  required: z.boolean().optional(),
  onSignup: z.boolean().optional(),
  memberEditable: z.boolean().optional(),
  adminOnly: z.boolean().optional(),
  showOnProfile: z.boolean().optional(),
});

/** online: seen in the last 10 minutes; idle: within the hour; offline: longer ago or never. */
export const OnlineStatus = z.object({ status: z.enum(["online", "idle", "offline"]), lastSeenAt: z.date().nullable() });

export const MemberProfile = z.object({
  actor: ActorSummary,
  role: z.enum(["admin", "moderator", "member"]),
  bio: z.string().nullable(),
  joinedAt: z.date(),
  online: OnlineStatus,
  /** Profile fields the viewer may see (agents: only with `members.fields.read`, never admin-only ones). */
  fields: z.array(z.object({ field: ProfileField.pick({ id: true, type: true, label: true, adminOnly: true }), value: ProfileFieldValue })),
  followerCount: z.number().int(),
  followingCount: z.number().int(),
  isFollowing: z.boolean(),
  isMe: z.boolean(),
  /** "Show me in the directory": for the member themself and admins; null for others. */
  showInDirectory: z.boolean().nullable(),
  /** Why the viewer cannot message them right now, or null (a hint; opening the DM checks again). */
  messageRestriction: DmRestriction.nullable(),
  /** For agents: what they are for and who is responsible. */
  agent: z.object({ description: z.string().nullable(), owner: ActorSummary.nullable() }).nullable(),
  /** Gamification level and points; null for agents. */
  level: z.object({ level: z.number().int(), name: z.string(), renamed: z.boolean(), points: z.number().int() }).nullable(),
});

export const MyProfile = z.object({
  displayName: z.string(),
  handle: z.string(),
  avatarUrl: z.string().nullable(),
  headline: z.string().nullable(),
  bio: z.string().nullable(),
  /** Off: not listed in the member directory, member search or leaderboards. */
  showInDirectory: z.boolean(),
  /** IANA time zone (picked, or last reported by a device); null: none yet. */
  timezone: z.string().nullable(),
  /** True: the zone follows the device (the apps report it); false: the member picked it in settings. */
  timezoneAuto: z.boolean(),
  /** The member's own language; null: the community default (`defaultLanguage`). */
  language: CommunityLanguage.nullable(),
  defaultLanguage: CommunityLanguage,
  fields: z.array(z.object({ field: ProfileField, value: ProfileFieldValue.nullable(), editable: z.boolean() })),
  /** Required fields still empty (onboarding asks for them). */
  missingRequired: z.array(Uuid),
});

export const DirectoryFilterOp = z.enum(["is", "is_not", "contains", "not_contains", "empty", "not_empty"]);
export const DirectoryFilter = z.object({
  /** `kind`, `tag`, `online`, or a profile field id. */
  key: z.string().min(1).max(64),
  op: DirectoryFilterOp,
  /** Not needed for empty / not empty. Tags by id; kind `human` or `agent`; online `online`, `idle` or `offline`. */
  value: z.string().max(255).optional(),
});

export const DirectoryMember = z.object({
  actor: ActorSummary,
  role: z.enum(["admin", "moderator", "member"]),
  joinedAt: z.date(),
  online: OnlineStatus,
  isFollowing: z.boolean(),
});

export const DirectorySettings = z.object({
  /** Filters shown before a member adds their own (set by admins). */
  defaultFilters: z.array(z.string()),
  /** What the viewer can filter on: built-in filters and the profile fields they may use. */
  available: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      type: z.union([z.enum(["kind", "tag", "online"]), ProfileFieldType]),
      ops: z.array(DirectoryFilterOp),
      options: z.array(z.object({ value: z.string(), label: z.string() })),
    }),
  ),
});

export const NearbyMember = z.object({ actor: ActorSummary, location: z.string(), distanceKm: z.number() });

export const ProfileActivityItem = z.object({
  kind: z.enum(["post", "comment"]),
  id: Uuid,
  at: z.date(),
  excerpt: z.string(),
  /** The post itself, or the post commented on. */
  post: z.object({ id: Uuid, title: z.string() }),
  space: z.object({ id: Uuid, name: z.string(), emoji: z.string().nullable() }),
});

export const ActivityHeatmap = z.object({
  from: z.string(),
  to: z.string(),
  /** Days with activity only (UTC dates). */
  days: z.array(z.object({ date: z.string(), count: z.number().int() })),
  total: z.number().int(),
});

// --- Gamification ---------------------------------------------------------------------------------

/**
 * One of the nine levels: its number, name and the points it takes. `renamed` says an admin chose the name; otherwise
 * it is the default one, in the viewer's language.
 */
export const Level = z.object({ level: z.number().int(), name: z.string(), renamed: z.boolean(), minPoints: z.number().int() });

/** What reaching a level unlocks: writing in a space or taking a course (only ones the viewer can see), or starting DMs. */
export const LevelUnlock = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("space"), space: z.object({ id: Uuid, name: z.string(), emoji: z.string().nullable(), type: SpaceType }) }),
  z.object({ kind: z.literal("course"), course: z.object({ id: Uuid, name: z.string(), emoji: z.string().nullable() }) }),
  z.object({ kind: z.literal("dms") }),
]);

export const Gamification = z.object({
  levels: z.array(
    Level.extend({
      /** Members (people, listed in the directory) at this level now. */
      memberCount: z.number().int(),
      unlocks: z.array(LevelUnlock),
    }),
  ),
  /** The viewer's points and level; null for agents. */
  me: z
    .object({
      points: z.number().int(),
      level: z.number().int(),
      /** Points the next level needs in total; null at the top level. */
      nextLevelAt: z.number().int().nullable(),
    })
    .nullable(),
  /** Members below this level cannot start DMs with members (1: no gate). */
  dmMinLevel: z.number().int(),
});

export const LeaderboardWindow = z.enum(["7d", "30d", "all"]);

export const LeaderboardEntry = z.object({ rank: z.number().int(), actor: ActorSummary, points: z.number().int() });

// --- New-member activation (#11) ---------------------------------------------------------------

export const WelcomeDmSettings = z.object({
  enabled: z.boolean(),
  /** An agent, admin or moderator; null: the community's built-in guide agent. */
  senderId: Uuid.nullable(),
  /** Minutes after admission. */
  delayMinutes: z.number().int().min(1).max(5),
  /** Plain text with the variables `{名字}` (the member's name) and `{社区名}` (the community's name). */
  template: z.string().min(1).max(2000),
});

export const ChecklistItemKind = z.enum(["profile", "introduce", "join_space", "comment", "custom"]);

export const ChecklistItem = z.object({
  id: z.string(),
  /** profile, introduce, join_space and comment are checked from the member's data; custom steps are ticked by the member. */
  kind: ChecklistItemKind,
  title: z.string(),
  description: z.string().nullable(),
  url: z.string().nullable(),
  /** introduce: posting in this space; join_space: joining this space. */
  spaceId: Uuid.nullable(),
});

export const ChecklistItemInput = z.object({
  id: z.string().max(64).optional(),
  kind: ChecklistItemKind,
  title: z.string().trim().min(1).max(100),
  description: z.string().max(300).nullable().optional(),
  url: z.string().max(2000).nullable().optional(),
  spaceId: Uuid.nullable().optional(),
});

export const Onboarding = z.object({
  checklist: z.object({
    enabled: z.boolean(),
    /** Shown until every step is done or the member closes it. */
    visible: z.boolean(),
    dismissed: z.boolean(),
    complete: z.boolean(),
    doneCount: z.number().int(),
    items: z.array(ChecklistItem.extend({ done: z.boolean() })),
  }),
  /** Show the "first minute" welcome page (once, in the first week). */
  showWelcome: z.boolean(),
  /** The first-post moment, until seen. */
  firstPost: z
    .object({
      postId: Uuid,
      title: z.string().nullable(),
      spaceId: Uuid,
      spaceName: z.string(),
      audience: z.number().int(),
      pendingReview: z.boolean(),
    })
    .nullable(),
});

export const Welcome = z.object({
  community: z.object({ name: z.string(), logoUrl: z.string().nullable(), description: z.string().nullable(), introVideoUrl: z.string().nullable() }),
  memberCount: z.number().int(),
  similar: z.array(z.object({ actor: ActorSummary, reason: z.string().nullable() })),
  introSpace: z.object({ id: Uuid, name: z.string(), emoji: z.string().nullable(), memberCount: z.number().int() }).nullable(),
  introDraft: z.string(),
});

export const OnboardingSettings = z.object({
  welcomeDm: WelcomeDmSettings,
  effectiveSender: ActorSummary.nullable(),
  senders: z.array(ActorSummary),
  checklistEnabled: z.boolean(),
  checklist: z.array(ChecklistItem),
  description: z.string().nullable(),
  /** The About text as rich text; null: `description` alone (plain text). */
  about: RichText.nullable(),
  introVideoUrl: z.string().nullable(),
});

export const CommunityRules = z.object({
  rules: RichText.nullable(),
  /** The rules as plain text (for agents citing them). */
  rulesText: z.string(),
  updatedAt: z.date().nullable(),
});

export const CommunityAbout = z.object({
  name: z.string(),
  slug: z.string(),
  logoUrl: z.string().nullable(),
  description: z.string().nullable(),
  /** The About text as rich text (render it when set; `description` is its plain text). */
  about: RichText.nullable(),
  introVideoUrl: z.string().nullable(),
  joinPolicy: z.enum(["open", "approval", "invite"]),
  /** The community's brand colour (#RRGGBB), or null for the default. */
  brandColor: z.string().nullable(),
  /** The space pinned to the top bar, when the viewer can see it (null for visitors). */
  topBarSpace: z.object({ id: Uuid, name: z.string(), emoji: z.string().nullable() }).nullable(),
  memberCount: z.number().int(),
  admins: z.array(z.object({ displayName: z.string(), handle: z.string(), avatarUrl: z.string().nullable(), headline: z.string().nullable() })),
});

export const CommunitySettings = z.object({
  name: z.string(),
  slug: z.string(),
  logoUrl: z.string().nullable(),
  brandColor: z.string().nullable(),
  defaultLanguage: CommunityLanguage,
  /** IANA time zone the community runs on (event pages show it next to the member's own); null: not set. */
  timezone: z.string().nullable(),
  topBarSpaceId: Uuid.nullable(),
});

export const SidebarLink = z.object({ id: Uuid, label: z.string(), url: z.string(), emoji: z.string().nullable(), position: z.number().int() });

// --- Courses (#12) ----------------------------------------------------------------------------------

export const CourseAccess = z.enum(["open", "private", "level", "time", "paid"]);
export const CourseRole = z.enum(["instructor", "ta", "student"]);
export const SectionDrip = z.enum(["none", "days", "date"]);

/** A course's rules: who may take it, sequence, the watch rule and where drip counts from. */
export const CourseSettings = z.object({
  /**
   * open: every member who can see it; private: granted members (by hand or an access group); level: level ≥ minLevel; time: minDaysSinceJoin days in the
   * community; paid: members who bought it (sold on the web only, by a payment module) or were granted it.
   */
  access: CourseAccess,
  minLevel: z.number().int().min(1).max(9),
  minDaysSinceJoin: z.number().int().min(0).max(999),
  /** Each lesson opens when the previous one is complete. */
  sequential: z.boolean(),
  /** Completing a lesson with a video needs `watchThreshold` percent watched (as the player reports it). */
  requireWatch: z.boolean(),
  watchThreshold: z.number().int().min(1).max(100),
  /** "N days" drip counts from the enrollment, from joining the community, or from the start of the student's run (cohort). */
  dripFrom: z.enum(["enrollment", "community_join", "run_start"]),
  /** Tell students when a dripped section opens. */
  notifyOnUnlock: z.boolean(),
  /** Issue a certificate (with a public verification page) when a student completes the course and passes every quiz. */
  issueCertificates: z.boolean(),
});

/** Why something in a course is closed to the viewer (shown as a RestrictedAction). */
export const CourseLock = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("private") }),
  /** A paid course the viewer has not bought (see `purchase` on the course). */
  z.object({ kind: z.literal("paid") }),
  z.object({ kind: z.literal("level"), requiredLevel: z.number().int(), level: z.number().int() }),
  z.object({ kind: z.literal("time"), requiredDays: z.number().int(), days: z.number().int() }),
  /** unlockAt null: opens `days` days after the member starts the course (not started yet). */
  z.object({ kind: z.literal("drip"), unlockAt: z.date().nullable(), days: z.number().int().nullable() }),
  z.object({ kind: z.literal("sequential"), lessonId: Uuid, lessonTitle: z.string() }),
  /** A gating quiz in an earlier lesson has to be passed first. */
  z.object({ kind: z.literal("quiz"), lessonId: Uuid, lessonTitle: z.string() }),
]);

export const CourseProgress = z.object({ completed: z.number().int(), total: z.number().int(), percent: z.number().int() });

/** A certificate as its holder sees it; `code` is its public id (the verification page). */
export const CertificateRef = z.object({ code: z.string(), issuedAt: z.date() });

/** The viewer's state for one quiz block. */
export const QuizState = z.object({
  blockId: z.string(),
  attempts: z.number().int(),
  /** null: unlimited. */
  attemptsLeft: z.number().int().nullable(),
  bestScore: z.number().int().nullable(),
  passed: z.boolean(),
  passPercent: z.number().int(),
  gate: z.boolean(),
});

export const CourseEnrollment = z.object({
  role: CourseRole,
  /** run: through a run (cohort); it lasts while they are in the run. purchase: bought it (a full refund or dispute takes it away). */
  source: z.enum(["self", "manual", "access_group", "import", "run", "purchase"]),
  /** The run (cohort) the member takes the course in. */
  runId: Uuid.nullable(),
  /** An admin or instructor released everything for this member. */
  unlockAll: z.boolean(),
  enrolledAt: z.date(),
  completedAt: z.date().nullable(),
  lastLessonId: Uuid.nullable(),
});

const BlockId = z.string().min(1).max(64);
const Url = z.string().trim().min(1).max(2000);
const Transcript = z.string().max(200_000).nullable().optional().describe("Pasted or uploaded transcript text; it is searchable");

/** uploading: waiting for the bytes; processing: the host is preparing it (Stream transcodes); ready: playable; error: the host gave up. */
export const VideoStatus = z.enum(["uploading", "processing", "ready", "error"]);
/** A hosted lesson video (Cloudflare Stream or the deployment's file storage). Its address is issued per playback, never stored. */
export const Video = z.object({
  id: Uuid,
  /** The course (or, for imported videos, the space of the post) it belongs to. */
  spaceId: Uuid,
  provider: z.enum(["stream", "storage"]),
  status: VideoStatus,
  filename: z.string(),
  contentType: z.string(),
  size: z.number().int().nullable(),
  durationSeconds: z.number().int().nullable(),
  thumbnailUrl: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: z.date(),
  readyAt: z.date().nullable(),
});
/**
 * Where the browser sends a video's bytes. `put`: one PUT of the whole file with `headers` (storage). `tus`: a tus 1.0
 * upload already created on Cloudflare Stream; send PATCH requests of `chunkSize` bytes with `Upload-Offset` (resumable).
 */
export const VideoUploadTicket = z.object({
  video: Video,
  upload: z.discriminatedUnion("protocol", [
    z.object({ protocol: z.literal("put"), url: z.string(), headers: z.record(z.string(), z.string()) }),
    z.object({ protocol: z.literal("tus"), url: z.string(), headers: z.record(z.string(), z.string()), chunkSize: z.number().int() }),
  ]),
  expiresAt: z.date(),
});
/**
 * Where to play a video, for about an hour (longer for long videos): `hls` is an HLS manifest (Stream), `file` the file
 * itself (storage; a same-origin `/api/videos/stream/…` path on the API's disk). Ask again after `expiresAt`.
 */
export const VideoPlayback = z.object({
  videoId: Uuid,
  kind: z.enum(["hls", "file"]),
  url: z.string(),
  contentType: z.string(),
  expiresAt: z.date(),
  durationSeconds: z.number().int().nullable(),
  thumbnailUrl: z.string().nullable(),
});

/**
 * A quiz question: single choice (one right option), multiple choice (exactly the right set) or short answer (one
 * of `acceptedAnswers`, case-insensitive). Students get questions without answers and explanations; those who
 * teach get everything.
 */
export const QuizQuestion = z.object({
  id: BlockId,
  kind: z.enum(["single", "multiple", "short"]),
  prompt: z.string().trim().min(1).max(2000),
  options: z.array(z.object({ id: BlockId, text: z.string().trim().min(1).max(500) })).max(20).default([]),
  correctOptionIds: z.array(BlockId).max(20).optional(),
  acceptedAnswers: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
  explanation: z.string().max(2000).nullable().optional(),
});

/** The block types, with the id required (stored blocks) or optional (blocks sent by editors; new ones get an id). */
const lessonBlocks = <I extends z.ZodType<string | undefined>>(id: I) =>
  [
    z.object({ id, type: z.literal("text"), doc: RichText }),
    z.object({
      id,
      type: z.literal("video"),
      url: z.string().trim().max(2000).default("").describe("A video file or a YouTube, Vimeo or Bilibili link; empty when `videoId` is set"),
      videoId: Uuid.nullable().optional().describe("A hosted video of this course (POST /videos); play it through GET /videos/{videoId}/playback"),
      title: z.string().max(300).nullable().optional(),
      durationSeconds: z.number().int().min(0).max(100_000).nullable().optional(),
      transcript: Transcript,
    }),
    z.object({ id, type: z.literal("embed"), url: Url, title: z.string().max(300).nullable().optional(), transcript: Transcript }),
    z.object({ id, type: z.literal("file"), url: Url, title: z.string().trim().min(1).max(300), sizeBytes: z.number().int().min(0).nullable().optional() }),
    z.object({
      id,
      type: z.literal("quiz"),
      title: z.string().max(300).nullable().optional(),
      questions: z.array(QuizQuestion).min(1).max(100),
      passPercent: z.number().int().min(0).max(100).describe("The score (percent of questions right) that passes"),
      maxAttempts: z.number().int().min(1).max(100).nullable().optional().describe("Retake limit; null or absent: unlimited"),
      instantFeedback: z.boolean().describe("Show right answers and explanations after each attempt"),
      gate: z.boolean().describe("The lessons after this one stay locked until the quiz is passed"),
    }),
    z.object({
      id,
      type: z.literal("assignment"),
      title: z.string().trim().min(1).max(300),
      instructions: RichText,
      dueAt: z.iso.datetime({ offset: true }).nullable().optional().describe("Due date (ISO 8601); students are reminded about 24 hours before"),
      visibility: z.enum(["course", "instructors"]).describe("course: classmates see submissions (peer review); instructors: only instructors and TAs"),
    }),
  ] as const;

/**
 * A lesson block. Text blocks hold ProseMirror JSON; video, embed and file are custom blocks; quiz and assignment
 * blocks are taken by students (see the quiz and assignment routes). Clients skip types they do not know.
 */
export const LessonBlock = z.discriminatedUnion("type", lessonBlocks(BlockId));
export const LessonBlockInput = z.discriminatedUnion("type", lessonBlocks(BlockId.optional()));

export const LessonResource = z.object({ id: BlockId, kind: z.enum(["link", "file"]), title: z.string().trim().min(1).max(300), url: Url });
export const LessonResourceInput = LessonResource.extend({ id: BlockId.optional() });

export const LessonSummary = z.object({
  id: Uuid,
  sectionId: Uuid,
  title: z.string(),
  position: z.number().int(),
  /** Drafts are listed only for those who teach. */
  status: z.enum(["draft", "published"]),
  /** Free preview: readable by members who have not enrolled. */
  isPreview: z.boolean(),
  hasVideo: z.boolean(),
  /** The lesson's length: set by those who teach, else the video blocks' durations (the player fills an empty one in). */
  durationSeconds: z.number().int().nullable(),
  /** Outline thumbnail; null: none (show the course cover or a placeholder). */
  thumbnailUrl: z.string().nullable(),
  publishedAt: z.date().nullable(),
  completed: z.boolean(),
  completedAt: z.date().nullable(),
  /** Set when the viewer cannot open it yet, and why. */
  lock: CourseLock.nullable(),
});

export const CourseSection = z.object({
  id: Uuid,
  title: z.string(),
  position: z.number().int(),
  drip: SectionDrip,
  dripDays: z.number().int().nullable(),
  dripAt: z.date().nullable(),
  /** For the viewer: when it opens (dripped sections; null when not dripped or not started yet), and whether it is still closed. */
  unlockAt: z.date().nullable(),
  locked: z.boolean(),
  lessons: z.array(LessonSummary),
});

export const SectionInfo = z.object({ id: Uuid, courseId: Uuid, title: z.string(), position: z.number().int(), drip: SectionDrip, dripDays: z.number().int().nullable(), dripAt: z.date().nullable() });

export const CourseSlug = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Lowercase letters, digits and single hyphens");
export const CourseFaqItem = z.object({ question: z.string().trim().min(1).max(300), answer: z.string().trim().min(1).max(4000) });

/** What the public sales page (/learn/<slug>) shows besides the card and the outline titles. */
export const CourseSalesPage = z.object({
  /** Visitors who are not signed in see it (never for courses in secret spaces). */
  publicSalesPage: z.boolean(),
  subtitle: z.string().nullable(),
  previewVideoUrl: z.string().nullable(),
  outcomes: z.array(z.string()),
  instructorBio: z.string().nullable(),
  faq: z.array(CourseFaqItem),
});

/** The sales-page fields as course create/update input. */
export const CourseSalesPageInput = z.object({
  slug: CourseSlug.optional(),
  publicSalesPage: z.boolean().optional(),
  subtitle: z.string().trim().max(300).nullable().optional(),
  previewVideoUrl: z.url().max(2000).nullable().optional(),
  outcomes: z.array(z.string().trim().min(1).max(300)).max(30).optional(),
  instructorBio: z.string().trim().max(4000).nullable().optional(),
  faq: z.array(CourseFaqItem).max(30).optional(),
});

/**
 * Buying a paid course (null for courses that are not `paid`). Courses are sold on the web only: the mobile apps
 * never show a buy button (App Store 3.1.1) and only open courses the member owns.
 * - priceDisplay: formatted price such as "$49.00" (null when no price is set);
 * - purchasable: a price is on sale and the viewer does not own the course: the web may show "Buy";
 * - owned: the viewer may take the course (bought, granted, or teaches it).
 */
/** One way to buy a course: the one-time price (`planId` null) or a monthly / yearly subscription plan. */
export const CoursePurchaseOption = z.object({
  planId: z.string().nullable(),
  interval: z.enum(["one_time", "month", "year"]),
  amount: z.number().int(),
  currency: z.string(),
  priceDisplay: z.string(),
});

export const CoursePurchase = z.object({
  priceDisplay: z.string().nullable(),
  /** Minor units (cents). */
  amount: z.number().int().nullable(),
  /** ISO 4217, lowercase. */
  currency: z.string().nullable(),
  purchasable: z.boolean(),
  owned: z.boolean(),
  /** Every way to buy (one-time price and/or subscription plans); empty when nothing is on sale. */
  options: z.array(CoursePurchaseOption),
});

const CourseInfo = z.object({
  /** A course's id is its space's id. */
  id: Uuid,
  /** Address of its public sales page (/learn/<slug>). */
  slug: z.string().nullable(),
  name: z.string(),
  emoji: z.string().nullable(),
  description: z.string().nullable(),
  coverUrl: z.string().nullable(),
  visibility: SpaceVisibility,
  acceptsJoinRequests: z.boolean(),
  settings: CourseSettings,
});

export const CourseCard = CourseInfo.extend({
  /** False for non-members of a private course space: card and lock only. */
  canView: z.boolean(),
  purchase: CoursePurchase.nullable(),
  role: CourseRole.nullable(),
  enrolled: z.boolean(),
  /** May take the course; otherwise `lock` says why. */
  granted: z.boolean(),
  lock: CourseLock.nullable(),
  lessonCount: z.number().int(),
  progress: CourseProgress,
  nextLessonId: Uuid.nullable(),
  studentCount: z.number().int(),
});

export const CourseDetail = CourseInfo.extend({
  canView: z.boolean(),
  purchase: CoursePurchase.nullable(),
  salesPage: CourseSalesPage,
  /** Edits the course (community staff and instructors). */
  canEdit: z.boolean(),
  /** Sees drafts and every lesson unlocked (staff, instructors, TAs). */
  teaches: z.boolean(),
  role: CourseRole.nullable(),
  enrollment: CourseEnrollment.nullable(),
  granted: z.boolean(),
  lock: CourseLock.nullable(),
  progress: CourseProgress,
  /** "Continue learning": the first open lesson not completed yet. */
  nextLessonId: Uuid.nullable(),
  studentCount: z.number().int(),
  sections: z.array(CourseSection),
  /** The viewer's certificate for this course, once earned. */
  certificate: CertificateRef.nullable(),
});

/** A price on the public sales page (null when the course is not sold or no price is set). */
export const PublicCourseOffer = z.object({ priceDisplay: z.string(), amount: z.number().int(), currency: z.string(), purchasable: z.boolean(), options: z.array(CoursePurchaseOption) });

/**
 * A course in the public catalog (`GET /api/public/courses`, no sign-in): only courses whose sales page is on and whose
 * space is not secret. Never lesson bodies, resources or video URLs.
 */
export const PublicCourseCard = z.object({
  id: Uuid,
  slug: z.string(),
  name: z.string(),
  emoji: z.string().nullable(),
  subtitle: z.string().nullable(),
  description: z.string().nullable(),
  coverUrl: z.string().nullable(),
  access: CourseAccess,
  lessonCount: z.number().int(),
  totalDurationSeconds: z.number().int(),
  offer: PublicCourseOffer.nullable(),
});

/** A course's public sales page (`GET /api/public/courses/<slug>`): the card, the sales fields and the outline titles and lengths. */
export const PublicCourseDetail = PublicCourseCard.extend({
  previewVideoUrl: z.string().nullable(),
  outcomes: z.array(z.string()),
  instructorBio: z.string().nullable(),
  faq: z.array(CourseFaqItem),
  community: z.object({ slug: z.string(), name: z.string() }),
  sections: z.array(
    z.object({
      title: z.string(),
      lessons: z.array(z.object({ title: z.string(), durationSeconds: z.number().int().nullable(), isPreview: z.boolean(), hasVideo: z.boolean() })),
    }),
  ),
});

export const LessonDetail = LessonSummary.extend({
  courseId: Uuid,
  courseName: z.string(),
  /** Null when locked. */
  blocks: z.array(LessonBlock).nullable(),
  resources: z.array(LessonResource).nullable(),
  /** The bound discussion post, when the viewer can read its space. */
  discussionPostId: Uuid.nullable(),
  watchedPercent: z.number().int(),
  /** The viewer saved it. */
  bookmarked: z.boolean(),
  prevLessonId: Uuid.nullable(),
  nextLessonId: Uuid.nullable(),
  canComplete: z.boolean(),
  /** Percent of the video to watch before completing (the course's watch rule), or null. */
  watchRequired: z.number().int().nullable(),
  progress: CourseProgress,
  canEdit: z.boolean(),
  teaches: z.boolean(),
  /** The viewer's state for each quiz block in the lesson. */
  quizzes: z.array(QuizState),
  /** The hosted videos the blocks show (`videoId`) and their state; players wait for `ready`. Empty when locked. */
  videos: z.array(z.object({ id: Uuid, status: VideoStatus, durationSeconds: z.number().int().nullable(), thumbnailUrl: z.string().nullable() })),
});

export const LessonProgressResult = z.object({
  lessonId: Uuid,
  completed: z.boolean(),
  watchedPercent: z.number().int(),
  progress: CourseProgress,
  /** Where "Complete and continue" goes. */
  nextLessonId: Uuid.nullable(),
  courseCompleted: z.boolean(),
});

export const CourseMember = CourseEnrollment.extend({ actor: ActorSummary, lastActivityAt: z.date().nullable(), progress: CourseProgress });

export const LessonSearchHit = z.object({ lessonId: Uuid, courseId: Uuid, courseName: z.string(), title: z.string(), snippet: z.string() });

// --- Course operations (#13) --------------------------------------------------------------------------


/** What the public verification page shows: names, course, community and date only. */
export const PublicCertificate = z.object({
  code: z.string(),
  recipientName: z.string(),
  courseName: z.string(),
  communityName: z.string(),
  issuedAt: z.date(),
});

/** How one question went in an attempt; with instant feedback, the right answer and explanation too. */
export const QuizQuestionResult = z.object({
  questionId: z.string(),
  correct: z.boolean(),
  correctOptionIds: z.array(z.string()).optional(),
  acceptedAnswers: z.array(z.string()).optional(),
  explanation: z.string().nullable().optional(),
});


export const QuizAttemptResult = QuizState.extend({
  score: z.number().int(),
  attemptPassed: z.boolean(),
  /** Per question; right answers only when the quiz gives instant feedback. */
  results: z.array(QuizQuestionResult),
  certificate: CertificateRef.nullable(),
});

export const QuizAnswer = z.object({ questionId: z.string().min(1).max(64), optionIds: z.array(z.string().min(1).max(64)).max(20).optional(), text: z.string().max(2000).optional() });

export const SubmissionStatus = z.enum(["draft", "submitted", "reviewed"]);

export const SubmissionComment = z.object({
  id: Uuid,
  kind: z.enum(["feedback", "comment"]),
  /** draft: an agent TA's feedback waiting for a person (only those who teach see it). */
  status: z.enum(["draft", "published", "discarded"]),
  author: ActorSummary,
  /** The agent TA that drafted feedback a person approved. */
  draftedBy: ActorSummary.nullable(),
  viaAgent: ActorSummary.nullable(),
  body: RichText,
  createdAt: z.date(),
});

export const Submission = z.object({
  id: Uuid,
  courseId: Uuid,
  lessonId: Uuid,
  lessonTitle: z.string(),
  blockId: z.string(),
  assignmentTitle: z.string(),
  dueAt: z.date().nullable(),
  author: ActorSummary,
  body: RichText,
  status: SubmissionStatus,
  submittedAt: z.date().nullable(),
  /** Submitted after the due date. */
  late: z.boolean(),
  reviewedAt: z.date().nullable(),
  reviewedBy: ActorSummary.nullable(),
  updatedAt: z.date(),
  comments: z.array(SubmissionComment),
  /** Agent feedback drafts waiting for a person (those who teach). */
  pendingDrafts: z.number().int(),
});

export const AssignmentView = z.object({
  lessonId: Uuid,
  blockId: z.string(),
  title: z.string(),
  dueAt: z.date().nullable(),
  visibility: z.enum(["course", "instructors"]),
  /** The viewer's own submission (a draft too). */
  mine: Submission.nullable(),
  /** Classmates' submitted work (course visibility), or every submission for those who teach. */
  submissions: z.array(Submission),
  canSubmit: z.boolean(),
  teaches: z.boolean(),
});

export const ProgressStudent = z.object({
  actor: ActorSummary,
  enrolledAt: z.date(),
  lastActivityAt: z.date().nullable(),
  completedAt: z.date().nullable(),
  progress: CourseProgress,
  certificateCode: z.string().nullable(),
  /** Completed lessons (published ones). */
  lessons: z.array(z.object({ lessonId: Uuid, completedAt: z.date() })),
  quizzes: z.array(z.object({ lessonId: Uuid, blockId: z.string(), attempts: z.number().int(), bestScore: z.number().int().nullable(), passed: z.boolean() })),
  assignments: z.array(z.object({ lessonId: Uuid, blockId: z.string(), status: z.enum(["missing", "draft", "submitted", "reviewed"]), late: z.boolean() })),
});

export const CourseProgressReport = z.object({
  courseId: Uuid,
  courseName: z.string(),
  lessons: z.array(
    z.object({
      id: Uuid,
      title: z.string(),
      sectionTitle: z.string(),
      quizzes: z.array(z.object({ blockId: z.string(), title: z.string() })),
      assignments: z.array(z.object({ blockId: z.string(), title: z.string(), dueAt: z.date().nullable() })),
    }),
  ),
  students: z.array(ProgressStudent),
  /** Per published lesson in order: how many students completed it, and how many are stuck there (their first unfinished lesson). */
  funnel: z.array(z.object({ lessonId: Uuid, title: z.string(), completed: z.number().int(), stuck: z.number().int() })),
  completion: z.object({ students: z.number().int(), completed: z.number().int(), percent: z.number().int(), certificates: z.number().int() }),
});

export const NudgeReason = z.object({ kind: z.enum(["overdue", "inactive", "quiz_failed"]), label: z.string() });

export const BehindStudent = z.object({ actor: ActorSummary, progress: CourseProgress, lastActivityAt: z.date().nullable(), reasons: z.array(NudgeReason) });

export const CourseNudge = z.object({
  id: Uuid,
  courseId: Uuid,
  student: ActorSummary,
  reasons: z.array(NudgeReason),
  message: z.string().nullable(),
  status: z.enum(["suggested", "sent", "dismissed"]),
  /** Null: suggested by the system (the worker). */
  suggestedBy: ActorSummary.nullable(),
  viaAgent: ActorSummary.nullable(),
  decidedBy: ActorSummary.nullable(),
  decidedAt: z.date().nullable(),
  createdAt: z.date(),
});

// --- Events ---------------------------------------------------------------------------------------

export const EventRsvpMode = z.enum(["self", "auto", "invited"]);
export const EventSettings = z.object({
  /** self: members RSVP themselves; auto: space members are invited and marked going on publish; invited: they get an invitation on publish. */
  rsvpMode: EventRsvpMode,
});

export const EventLocationInput = z.object({
  type: EventLocationType,
  /** In person: the address. */
  address: z.string().max(500).nullable().optional(),
  /** Online: an external meeting link (Zoom, Tencent Meeting…); shown to people going, hosts and staff. */
  url: z.url().max(2000).nullable().optional(),
});

/** RRULE-style repetition, in the event's time zone. Ends on a date or after a number of times (at most 100, within two years; ten for yearly series). */
export const RecurrenceRule = z
  .object({
    freq: z.enum(["daily", "weekly", "monthly", "yearly"]),
    interval: z.number().int().min(1).max(52).default(1),
    /** Weekly: the weekdays (0 = Monday … 6 = Sunday); default the first event's. */
    byWeekday: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    /** Last day an occurrence may start on (YYYY-MM-DD, in the event's time zone). */
    until: z.iso.date().optional(),
    count: z.number().int().min(1).max(100).optional(),
  })
  .refine((r) => !!r.until !== !!r.count, "Give either until or count");

/** Who may RSVP besides hosts, invitees and staff: members of any of these access groups, or members at this level or above. */
export const RsvpRestrictionInput = z.object({ accessGroupIds: z.array(Uuid).max(20).default([]), minLevel: z.number().int().min(2).max(9).nullable().default(null) });

export const EventReminderAudience = z.enum(["going", "not_going", "invited"]);
export const EventReminderInput = z.object({
  /** Variables (written as is): {名字} name, {活动} event, {开始时间} start time, {结束时间} end time, {时区} time zone, {地点} location, {链接} link; times in each recipient's time zone. */
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(5000),
  /** Counted from the start or the end (recaps). */
  anchor: z.enum(["start", "end"]).default("start"),
  /** Minutes before the anchor; negative: after it (e.g. -60 with anchor end = an hour after the event). */
  offsetMinutes: z.number().int().min(-86400).max(86400),
  audience: EventReminderAudience.default("going"),
  /** A host, or one of the community's agents ("Sent by X"). Default: whoever adds it. */
  senderId: Uuid.nullable().optional(),
});

export const EventReminder = z.object({
  id: Uuid,
  subject: z.string(),
  body: z.string(),
  anchor: z.enum(["start", "end"]),
  offsetMinutes: z.number().int(),
  audience: EventReminderAudience,
  /** The built-in 24-hour reminder (editable, deletable). */
  isDefault: z.boolean(),
  /** Null: the event's author sends it, and is hidden from the viewer (`authorHidden` on the post). */
  sender: ActorSummary.nullable(),
  updatedBy: ActorSummary.nullable(),
  sendAt: z.date(),
  sentCount: z.number().int(),
});

/** Why the viewer cannot RSVP (or take an answer back), or null when they can: the RSVP call's own answer. */
export const RsvpGate = z
  .object({
    code: z.enum(["not_published", "ended", "join_space", "restricted", "not_allowed"]),
    reason: z.string(),
    accessGroups: z.array(z.object({ id: Uuid, name: z.string() })).optional(),
    minLevel: z.number().int().nullable().optional(),
    level: z.number().int().nullable().optional(),
  })
  .nullable();

export const EventSummary = z.object({
  id: Uuid,
  spaceId: Uuid,
  spaceName: z.string(),
  spaceEmoji: z.string().nullable(),
  title: z.string(),
  excerpt: z.string(),
  coverUrl: z.string().nullable(),
  status: z.enum(["draft", "scheduled", "pending", "published", "rejected"]),
  startsAt: z.date(),
  endsAt: z.date(),
  /** IANA time zone the host planned in. */
  timezone: z.string(),
  location: EventLocation,
  capacity: z.number().int().nullable(),
  goingCount: z.number().int(),
  waitlistCount: z.number().int(),
  /** Full: going reached capacity; new RSVPs join the waitlist. */
  full: z.boolean(),
  /** Without the post's author while they are hidden from the viewer (`authorHidden` on the post), so it can be empty. */
  hosts: z.array(ActorSummary),
  publicRsvp: z.boolean(),
  /** It is over: the card shows "Watch recording" (with `recordingUrl`) instead of "Join". */
  ended: z.boolean(),
  recordingUrl: z.string().nullable(),
  series: z.object({ id: Uuid, rule: z.record(z.string(), z.unknown()), occurrence: z.number().int() }).nullable(),
  /** The viewer saved it. */
  bookmarked: z.boolean(),
  viewer: z.object({
    rsvp: EventRsvpStatus.nullable(),
    invited: z.boolean(),
    host: z.boolean(),
    canManage: z.boolean(),
    rsvpGate: RsvpGate.optional(),
    /** The viewer blocked its author: only their held place is shown, and there is no page to open. */
    authorBlocked: z.boolean().optional(),
  }),
});

export const EventDetail = EventSummary.extend({
  post: Post,
  /** Why the viewer cannot RSVP (shown as a restricted action), or null. */
  rsvpGate: RsvpGate,
  attendeesPreview: z.array(ActorSummary),
  rsvpRestriction: z.object({ accessGroups: z.array(z.object({ id: Uuid, name: z.string() })), minLevel: z.number().int().nullable() }).nullable(),
  rsvpMode: EventRsvpMode,
  /** Public RSVP can be turned on (not in secret spaces). */
  publicRsvpAvailable: z.boolean(),
  googleCalendarUrl: z.string(),
  /**
   * "Add to Apple Calendar": path of this event's iCalendar file behind the member's secret calendar token (append to the
   * API origin; swap `https:` for `webcal:` to subscribe). Works without a session; resetting calendar feeds revokes it.
   * Null for agents.
   */
  calendarPath: z.string().nullable(),
  /** For hosts and moderators only. */
  reminders: z.array(EventReminder).nullable(),
});

export const EventAttendees = z.object({
  items: z.array(z.object({ actor: ActorSummary, status: EventRsvpStatus, auto: z.boolean(), respondedAt: z.date() })),
  /** Public RSVPs; emails only for hosts and moderators. */
  guests: z.array(z.object({ id: Uuid, name: z.string(), email: z.string().nullable(), status: EventRsvpStatus, respondedAt: z.date() })),
});

export const CalendarFeeds = z.object({
  /** Path of the member's own iCalendar feed (append to the API origin). */
  personal: z.string(),
  spaces: z.array(z.object({ spaceId: Uuid, name: z.string(), emoji: z.string().nullable(), path: z.string() })),
});

export const DigestEvent = z.object({
  id: Uuid,
  title: z.string(),
  spaceId: Uuid,
  startsAt: z.date(),
  endsAt: z.date(),
  timezone: z.string(),
  /** Start in the member's time zone. */
  when: z.string(),
  goingCount: z.number().int(),
  rsvp: EventRsvpStatus.nullable(),
});

// --- Cohorts (#14) ----------------------------------------------------------------------------------

export const RunAdmission = z.enum(["open", "application", "invite"]);
export const RunMemberStatus = z.enum(["applied", "waitlisted", "enrolled", "rejected", "removed", "withdrawn"]);
export const RunFormKind = z.enum(["goals", "midpoint", "final", "survey"]);
export const RunQuestion = z.object({ id: z.string(), prompt: z.string(), kind: z.enum(["text", "rating"]), required: z.boolean() });
export const RunQuestionInput = z.object({
  id: z.string().min(1).max(64).optional(),
  prompt: z.string().trim().min(1).max(500),
  /** rating: 1–5. */
  kind: z.enum(["text", "rating"]).default("text"),
  required: z.boolean().default(true),
});
export const RunAnswer = z.object({ questionId: z.string(), prompt: z.string(), answer: z.string() });
export const RunAnswerInput = z.object({ questionId: z.string().min(1).max(64), answer: z.string().max(5000) });

/** A run (cohort) of a course as listed on the course page. */
export const CourseRunSummary = z.object({
  id: Uuid,
  courseId: Uuid,
  title: z.string(),
  startsAt: z.date(),
  endsAt: z.date(),
  timezone: z.string(),
  phase: z.enum(["upcoming", "active", "ended"]),
  weekCount: z.number().int(),
  /** open: enroll while seats last, then the waitlist; application: apply, an instructor approves; invite: seats given by instructors and admins. */
  admission: RunAdmission,
  /** Students; null: unlimited. */
  capacity: z.number().int().nullable(),
  enrollmentOpen: z.boolean(),
  enrolledCount: z.number().int(),
  waitlistCount: z.number().int(),
  seatsLeft: z.number().int().nullable(),
  full: z.boolean(),
  /** Text only: refunds need payments, which are not built yet. */
  refundPolicy: z.string().nullable(),
  viewer: z.object({ status: RunMemberStatus.nullable(), role: CourseRole.nullable() }),
});

/** An event of a run: where it sits in the weekly timeline, and the recap posted to the run's discussion. */
export const RunEvent = EventSummary.extend({
  /** 0: before the first week; weekCount + 1: after the last. */
  weekNumber: z.number().int(),
  /** Attached to its week by hand (otherwise placed by date). */
  weekAttached: z.boolean(),
  recap: z.object({ messageId: Uuid, spaceId: Uuid }).nullable(),
});

export const CourseRunDetail = CourseRunSummary.extend({
  courseName: z.string(),
  courseEmoji: z.string().nullable(),
  canManage: z.boolean(),
  teaches: z.boolean(),
  /** Why the viewer cannot enroll or apply themselves (shown as a RestrictedAction), or null. */
  enrollGate: z.object({ code: z.enum(["applied", "waitlisted", "ended", "invite_only", "closed", "locked"]), reason: z.string() }).nullable(),
  applicationQuestions: z.array(RunQuestion),
  /** The viewer's application or waitlist place, when they are not (yet) in. */
  application: z.object({ status: RunMemberStatus, answers: z.array(RunAnswer), reviewNote: z.string().nullable(), statusAt: z.date() }).nullable(),
  /** The run's discussion (chat) space and event space: members and those who teach only. */
  spaceId: Uuid.nullable(),
  eventSpaceId: Uuid.nullable(),
  /** Path of the iCalendar feed of the run's events (append to the API origin); members only. */
  calendarFeedPath: z.string().nullable(),
  weeks: z.array(
    z.object({
      id: Uuid.nullable(),
      number: z.number().int(),
      title: z.string().nullable(),
      description: z.string().nullable(),
      startsAt: z.date(),
      endsAt: z.date(),
      /** Course sections (modules) studied this week. */
      sections: z.array(z.object({ id: Uuid, title: z.string() })),
      events: z.array(RunEvent),
    }),
  ),
  outside: z.array(RunEvent),
  /** Reflections and the survey, with the viewer's answers (students). */
  forms: z.array(
    z.object({
      kind: RunFormKind,
      questions: z.array(RunQuestion),
      opensAt: z.date().nullable(),
      open: z.boolean(),
      response: z.object({ answers: z.array(RunAnswer), submittedAt: z.date(), updatedAt: z.date() }).nullable(),
    }),
  ),
});

export const CourseRunMember = z.object({
  actor: ActorSummary,
  role: CourseRole,
  status: RunMemberStatus,
  source: z.enum(["self", "manual", "application", "seat", "waitlist"]),
  answers: z.array(RunAnswer),
  /** An agent's recommendation on the approval card; a person decides. */
  suggestion: z.object({ verdict: z.enum(["approve", "reject"]), reason: z.string(), by: ActorSummary.nullable(), at: z.date() }).nullable(),
  reviewNote: z.string().nullable(),
  decidedBy: ActorSummary.nullable(),
  enrolledAt: z.date().nullable(),
  statusAt: z.date(),
});

export const CourseRunResponses = z.object({
  students: z.number().int(),
  forms: z.array(
    z.object({
      kind: RunFormKind,
      responses: z.number().int(),
      questions: z.array(
        z.object({
          id: z.string(),
          prompt: z.string(),
          kind: z.enum(["text", "rating"]),
          answered: z.number().int(),
          average: z.number().nullable(),
          /** Count of ratings 1 to 5. */
          distribution: z.array(z.number().int()).nullable(),
          answers: z.array(z.object({ actor: ActorSummary, answer: z.string() })),
        }),
      ),
    }),
  ),
  /** Agent summaries of the reflections, for instructors (never shown to students). */
  suggestions: z.array(z.object({ id: Uuid, kind: z.string(), body: z.string(), status: z.enum(["suggested", "kept", "dismissed"]), suggestedBy: ActorSummary, createdAt: z.date() })),
});

// --- Post interactions (issue #16): reactions, search, Ask, summaries --------------------------------------

export const ReactionKey = z.enum(["like", "celebrate", "support", "love", "insightful", "funny"]);

export const ReactionSettings = z.object({
  reactions: z.array(z.object({ key: ReactionKey, emoji: z.string(), label: z.string(), enabled: z.boolean() })),
});

export const ReactionBreakdown = z.object({
  /** People who reacted (each counted once). Null, like every count here: the post's likes are hidden, and `items` holds only the viewer's own. */
  total: z.number().int().nullable(),
  /** Admins and moderators of the space (people) see who reacted. */
  canSeePeople: z.boolean(),
  items: z.array(
    z.object({
      key: ReactionKey.nullable(),
      emoji: z.string(),
      label: z.string(),
      count: z.number().int().nullable(),
      reactedByMe: z.boolean(),
      people: z.array(ActorSummary).nullable(),
    }),
  ),
});

export const SearchType = z.enum(["posts", "comments", "messages", "members", "spaces", "events", "lessons"]);

export const SearchHit = z.object({
  type: SearchType,
  id: Uuid,
  title: z.string(),
  snippet: z.string(),
  /** Author (posts, comments), the member (members); null when hidden. */
  actor: ActorSummary.nullable(),
  at: z.date().nullable(),
  postId: Uuid.nullable(),
  /** Messages: the conversation to open. */
  roomId: Uuid.nullable(),
  spaceId: Uuid.nullable(),
  spaceName: z.string().nullable(),
  courseId: Uuid.nullable(),
  courseName: z.string().nullable(),
  /** Events. */
  startsAt: z.date().nullable(),
  /** Spaces. */
  spaceType: z.string().nullable(),
  visibility: z.string().nullable(),
  isMember: z.boolean().nullable(),
  /** Found by meaning (the vector index) rather than by its words. */
  semantic: z.boolean(),
});

export const SearchResults = z.object({ q: z.string(), groups: z.array(z.object({ type: SearchType, items: z.array(SearchHit), nextCursor: z.string().nullable() })) });

export const AskAnswer = z.object({
  question: z.string(),
  /** Null without a language model (or when it declined): the citations stand on their own. */
  answer: z.string().nullable(),
  generated: z.boolean(),
  citations: z.array(
    z.object({
      n: z.number().int(),
      type: SearchType,
      id: Uuid,
      title: z.string(),
      snippet: z.string(),
      postId: Uuid.nullable(),
      spaceId: Uuid.nullable(),
      spaceName: z.string().nullable(),
      courseId: Uuid.nullable(),
      courseName: z.string().nullable(),
    }),
  ),
  /** Always "Based only on content you can see". */
  note: z.string(),
});

export const PostSummary = z.object({
  summary: z.string(),
  /** False: extractive (no language model configured). */
  generated: z.boolean(),
  basedOn: z.object({ bodyChars: z.number().int(), comments: z.number().int() }),
});

// --- Agents (#17): management, wake-ups, "Ask" conversations, analytics, workflows ---------------------

export const AgentSpaceAction = z.enum(["read", "comment", "post", "chat", "moderate"]);
/** Per-space rows of the space × action matrix, and `default` for every other space. */
export const AgentSpacePermissions = z.object({
  default: z.array(AgentSpaceAction),
  spaces: z.record(z.string(), z.array(AgentSpaceAction)),
});
export const AgentSkipRule = z.enum(["off", "any_human", "staff", "accepted"]).describe("Skip commenting on posts someone already answered: off, any person, staff, or an accepted answer");
export const ApprovalAction = z.enum(["posts.create", "comments.create", "chat.dm"]);
export const WakeupType = z.enum(["mention", "dm", "reply", "conversation.message", "post.created", "member.joined", "ping"]);
export const BroadcastWakeup = z.enum(["post.created", "member.joined"]);

export const AgentConnection = z.object({
  mcpPath: z.string(),
  transport: z.string(),
  auth: z.string(),
  toolNaming: z.string(),
  eventsPath: z.string(),
  signatureHeader: z.string(),
});

export const AgentListItem = z.object({
  id: Uuid,
  handle: z.string(),
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
  headline: z.string().nullable(),
  description: z.string().nullable(),
  status: z.enum(["active", "deactivated"]),
  isBuiltin: z.boolean(),
  isAssistant: z.boolean(),
  owner: ActorSummary.nullable(),
  /** Actions its live keys allow. */
  scopes: z.array(z.string()),
  keyCount: z.number().int(),
  actionsThisWeek: z.number().int(),
});

export const ApiKeyInfo = z.object({
  id: Uuid,
  name: z.string(),
  prefix: z.string(),
  scopes: z.object({ actions: z.array(z.string()), spaceIds: z.array(Uuid).optional() }),
  expiresAt: z.date().nullable(),
  lastUsedAt: z.date().nullable(),
  revokedAt: z.date().nullable(),
  createdAt: z.date(),
});

export const AgentWebhook = z.object({
  id: Uuid,
  url: z.string(),
  /** Wake-up types it receives (empty: all). */
  events: z.array(z.string()),
  active: z.boolean(),
  secretHint: z.string(),
  createdAt: z.date(),
});

export const AgentDetail = z.object({
  id: Uuid,
  handle: z.string(),
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
  headline: z.string().nullable(),
  bio: z.string().nullable(),
  status: z.enum(["active", "deactivated"]),
  isBuiltin: z.boolean(),
  isAssistant: z.boolean(),
  owner: ActorSummary.nullable(),
  description: z.string().nullable(),
  model: z.string().nullable(),
  systemPrompt: z.string().nullable(),
  capabilities: z.array(z.string()),
  suggestedQuestions: z.array(z.string()),
  spacePermissions: AgentSpacePermissions.nullable(),
  approvalActions: z.array(z.string()),
  dailyQuota: z.number().int().nullable(),
  skipIfAnswered: AgentSkipRule,
  subscribedEvents: z.array(z.string()),
  subscribedSpaceIds: z.array(Uuid),
  usage: z.object({ today: z.number().int(), week: z.number().int() }),
  keys: z.array(ApiKeyInfo),
  webhooks: z.array(AgentWebhook),
  connection: AgentConnection,
});

export const AgentProfileInput = z.object({
  displayName: z.string().trim().min(1).max(100).optional(),
  avatarUrl: FileUrl.nullable().optional(),
  headline: z.string().max(255).nullable().optional(),
  bio: z.string().max(5000).nullable().optional(),
  ownerActorId: Uuid.nullable().optional().describe("The person who answers hand-offs and is responsible for it"),
  description: z.string().max(2000).nullable().optional(),
  model: z.string().max(100).nullable().optional(),
  systemPrompt: z.string().max(20000).nullable().optional(),
  suggestedQuestions: z.array(z.string().max(200)).max(6).optional(),
  capabilities: z.array(z.string().max(100)).max(50).optional(),
  isAssistant: z.boolean().optional().describe("Answers the members' Ask entry (one per community)"),
});

export const AgentLogEntry = z.object({
  id: Uuid,
  action: z.string(),
  subjectType: z.string(),
  subjectId: Uuid,
  payload: z.record(z.string(), z.unknown()),
  actor: ActorSummary.nullable(),
  /** Done by a member through the agent (via agent). */
  onBehalf: z.boolean(),
  createdAt: z.date(),
});

export const WebhookDelivery = z.object({
  id: Uuid,
  eventType: z.string(),
  agentEventId: Uuid,
  status: z.enum(["pending", "succeeded", "failed"]),
  attempts: z.number().int(),
  responseStatus: z.number().int().nullable(),
  lastError: z.string().nullable(),
  lastAttemptAt: z.date().nullable(),
  deliveredAt: z.date().nullable(),
  createdAt: z.date(),
});

/** A wake-up: what happened and where (ids only). Read the rest with the agent's key. */
export const Wakeup = z
  .object({
    id: Uuid,
    type: z.string(),
    agentId: Uuid,
    communityId: Uuid,
    /** Null: whoever did it is the author of a post whose author is hidden. */
    actorId: Uuid.nullable(),
    subject: z.object({ type: z.string(), id: Uuid }),
    occurredAt: z.string(),
    spaceId: Uuid.optional(),
    postId: Uuid.optional(),
    roomId: Uuid.optional(),
    parentId: Uuid.optional(),
    conversationId: Uuid.optional(),
  })
  .loose();

export const AgentDmRequest = z.object({
  id: Uuid,
  agent: ActorSummary,
  /** The first few recipients. */
  recipients: z.array(ActorSummary),
  recipientCount: z.number().int(),
  text: z.string(),
  reason: z.string().nullable(),
  workflowId: Uuid.nullable(),
  status: z.enum(["pending", "sent", "dismissed"]),
  decidedBy: ActorSummary.nullable(),
  decidedAt: z.date().nullable(),
  result: z.object({ sent: z.number().int(), skipped: z.number().int() }).nullable(),
  createdAt: z.date(),
});

export const AgentStats = z.object({
  answers: z.number().int(),
  conversationAnswers: z.number().int(),
  commentAnswers: z.number().int(),
  helpful: z.number().int(),
  unhelpful: z.number().int(),
  /** 👍 / (👍 + 👎); null without ratings. */
  helpfulRate: z.number().nullable(),
  conversations: z.number().int(),
  handoffs: z.number().int(),
  handoffRate: z.number().nullable(),
  actions: z.number().int(),
  /** Answers not rated 👎 and not handed off, plus agent comments, × minutesPerAnswer. */
  minutesSaved: z.number().int(),
});

export const AgentAnalytics = z.object({
  days: z.number().int(),
  minutesPerAnswer: z.number().int(),
  items: z.array(AgentStats.extend({ agent: ActorSummary })),
  totals: AgentStats,
  daily: z.array(z.object({ day: z.string(), answers: z.number().int() })),
});

export const AssistantCitation = AskAnswer.shape.citations.element;

export const AssistantMessage = z.object({
  id: Uuid,
  role: z.enum(["member", "agent", "human"]),
  author: ActorSummary,
  text: z.string(),
  citations: z.array(AssistantCitation),
  generated: z.boolean(),
  helpful: z.boolean().nullable(),
  createdAt: z.date(),
});

export const AssistantConversation = z.object({
  id: Uuid,
  title: z.string(),
  /** ai: the agent answers; handed_off: "Handed to a person" (waiting for a person); human: "AI paused" (a person is answering). */
  status: z.enum(["ai", "handed_off", "human"]),
  agent: ActorSummary,
  member: ActorSummary,
  takenOverBy: ActorSummary.nullable(),
  handedOffAt: z.date().nullable(),
  handoffNote: z.string().nullable(),
  lastMessage: z.object({ role: z.enum(["member", "agent", "human"]), excerpt: z.string() }).nullable(),
  lastMessageAt: z.date(),
  createdAt: z.date(),
  messages: z.array(AssistantMessage),
});

export const Assistant = z.object({
  agent: ActorSummary,
  bio: z.string().nullable(),
  description: z.string().nullable(),
  suggestedQuestions: z.array(z.string()),
  owner: ActorSummary.nullable(),
});

export const WorkflowTrigger = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("member_joined") }),
  z.object({ kind: z.literal("post_created"), spaceId: Uuid.nullable().optional() }),
  z.object({ kind: z.literal("keyword"), keywords: z.array(z.string().max(100)).min(1).max(50), spaceId: Uuid.nullable().optional() }),
  z.object({ kind: z.literal("event_ended"), spaceId: Uuid.nullable().optional() }),
]);
export const WorkflowAction = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("agent_comment"), text: z.string().max(5000).nullable().optional().describe("A template ({名字} is the member's name); empty: an answer from what the agent can see") }),
  z.object({ kind: z.literal("ai_flag"), risk: z.enum(["low", "medium", "high"]).optional() }),
  z.object({ kind: z.literal("ai_retitle") }),
  z.object({ kind: z.literal("ai_topic") }),
  z.object({ kind: z.literal("agent_dm"), text: z.string().min(1).max(5000).describe("Template: {名字} is the member's name, {社区名} the community's name") }),
]);

export const Workflow = z.object({
  id: Uuid,
  name: z.string(),
  enabled: z.boolean(),
  agent: ActorSummary,
  trigger: WorkflowTrigger,
  action: WorkflowAction,
  runs: z.record(z.string(), z.number().int()),
  lastRunAt: z.date().nullable(),
  createdAt: z.date(),
});

export const WorkflowRun = z.object({
  id: Uuid,
  subjectType: z.string(),
  subjectId: Uuid,
  status: z.enum(["done", "suggested", "skipped", "failed"]),
  detail: z.string().nullable(),
  generated: z.boolean(),
  createdAt: z.date(),
});

export const UploadPurpose = z
  .enum(["avatar", "community_logo", "post_cover", "post_image", "post_attachment", "chat_attachment", "assignment_submission", "cover", "page_image"])
  .describe("Sets the size limit, the allowed types and who may fetch the file");

export const Upload = z.object({
  id: Uuid,
  purpose: UploadPurpose,
  /**
   * Where the file is served: put it as it is into a profile, post, message or submission. Files on the API's own disk
   * are a same-origin path (`/files/…`; fetch it from the API's address), S3 uploads an absolute URL.
   */
  url: z.string(),
  contentType: z.string(),
  size: z.number().int(),
  filename: z.string(),
  status: z.enum(["pending", "ready"]),
  createdAt: z.date(),
});

export const UploadTicket = z.object({
  upload: Upload,
  /** PUT the file's bytes here with `headers`, then complete the upload. */
  uploadUrl: z.string(),
  method: z.literal("PUT"),
  headers: z.record(z.string(), z.string()),
  expiresAt: z.date(),
});

export const LiveRole = z.enum(["host", "guest", "viewer"]);
export const LiveTransport = z.enum(["mesh", "livekit"]);

const IceServer = z.object({ urls: z.array(z.string()), username: z.string().optional(), credential: z.string().optional() });

/**
 * How my place in a live room connects to its media. `livekit`: the server's address and an access token for this
 * room, whose grants follow my role (host and guests may publish, viewers only subscribe); role changes apply on the
 * same connection. `mesh`: ICE servers for RTCPeerConnection.
 */
export const LiveConnection = z.discriminatedUnion("transport", [
  z.object({ transport: z.literal("mesh"), iceServers: z.array(IceServer) }),
  z.object({ transport: z.literal("livekit"), url: z.string(), token: z.string(), expiresAt: z.date() }),
]);

/** An event's live room as the viewer sees it: `scheduled` until it first goes live. */
export const LiveRoom = z.object({
  eventId: Uuid,
  roomId: Uuid.nullable(),
  state: z.enum(["scheduled", "live", "ended"]),
  startedAt: z.date().nullable(),
  endedAt: z.date().nullable(),
  host: ActorSummary.nullable(),
  /** Who is in now, host first, then the guest. `id` is the participant (the peer signals are addressed to). */
  participants: z.array(z.object({ id: Uuid, actor: ActorSummary, role: LiveRole, joinedAt: z.date() })),
  me: z.object({ participantId: Uuid, role: LiveRole }).nullable(),
  /** The viewer may start, end and moderate the room (event hosts, admins and moderators). */
  canHost: z.boolean(),
  /** The host removed the viewer; they cannot join until the host allows it. */
  kicked: z.boolean(),
  /** Members the host removed (for hosts only). */
  removed: z.array(ActorSummary),
  /**
   * How media flows in this session: `mesh` (browsers connect to each other; signal with `live.signal`) or `livekit`
   * (a LiveKit server; connect with the token from `live.token`). Chosen when the room goes live.
   */
  transport: LiveTransport,
  maxParticipants: z.number().int(),
  /** How many guests may be on stage at once, besides the host. */
  maxGuests: z.number().int(),
  /** STUN/TURN servers for RTCPeerConnection, for participants of a mesh room only. */
  iceServers: z.array(IceServer),
});

export const LiveSignalPayload = z.union([
  z.object({ description: z.object({ type: z.enum(["offer", "answer"]), sdp: z.string().max(32_000) }) }),
  z.object({
    candidate: z
      .object({
        candidate: z.string().max(2000),
        sdpMid: z.string().max(100).nullable().optional(),
        sdpMLineIndex: z.number().int().min(0).max(100).nullable().optional(),
        usernameFragment: z.string().max(256).nullable().optional(),
      })
      .nullable(),
  }),
]);

/** The room's roster changed, or a signal waits for the viewer (fetch it with `live.signals`). */
export const LiveEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("live.roster"), roomId: Uuid }),
  z.object({ type: z.literal("live.signal"), roomId: Uuid, toActorId: Uuid }),
]);
