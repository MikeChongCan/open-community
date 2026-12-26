import { eventIterator, oc } from "@orpc/contract";
import { z } from "zod";
import { brandColorReadable } from "./brand";
import * as s from "./schemas";
import { landingContract } from "./landing";
import { oauthAppsContract, settingsContract } from "./settings";
import { waitlistContract } from "./waitlist";

export * from "./schemas";
export * from "./settings";
export * from "./landing";
export * from "./waitlist";
export {
  DIGEST_RULES,
  FIRST_REPLY_LABEL,
  notificationText,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_INFO,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_FILTER_LABELS,
  NOTIFICATION_FILTERS,
  NOTIFICATION_TABS,
  NOTIFICATION_TYPES,
  notificationFilterOf,
  notificationFilterTypes,
  notificationTypeInfo,
} from "./notification-types";
export { REACTIONS, REACTION_KEYS, reactionOf, type ReactionKey } from "./reactions";
export { brandColorReadable, brandContrast, brandTokens, contrastRatio, DEFAULT_BRAND_COLOR, HERE_CONTRAST, HEX_COLOR, luminance, MIN_BRAND_CONTRAST, mixOklab, oklabToHex, pageBrandTokens, toOklab, type BrandTokens } from "./brand";

/** A yes/no flag that also reads from REST query strings ("true" / "false"). */
const Flag = z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]);

/** Time, place and RSVP rules of an event. */
const EventFields = z.object({
  startsAt: s.DateTimeInput,
  endsAt: s.DateTimeInput,
  timezone: z.string().min(1).max(64).describe("IANA time zone, e.g. Asia/Shanghai"),
  location: s.EventLocationInput,
  capacity: z.number().int().min(1).max(100000).nullable().optional().describe("Null: unlimited; beyond it RSVPs join the waitlist"),
  rsvpRestriction: s.RsvpRestrictionInput.nullable().optional(),
  publicRsvp: z.boolean().optional().describe("Free events: visitors RSVP with a name and email on the public page"),
  hostIds: z.array(s.Uuid).min(1).max(10).optional(),
});

/**
 * The single source of truth for the API. Web and mobile consume it through
 * the typed oRPC client, external tools through the generated OpenAPI spec,
 * and agents through MCP tools derived from the same schemas.
 */
export const contract = {
  me: {
    get: oc.route({ method: "GET", path: "/me", summary: "Current actor" }).output(s.Me),
    profile: oc
      .route({ method: "GET", path: "/me/profile", summary: "My profile for editing: basics, my profile fields, required ones still missing" })
      .output(s.MyProfile),
    updateProfile: oc
      .route({ method: "PATCH", path: "/me/profile", summary: "Edit my profile, privacy (show me in the directory), time zone, language and the profile fields I may fill in" })
      .input(
        z.object({
          displayName: z.string().trim().min(1).max(100).optional(),
          avatarUrl: s.FileUrl.nullable().optional(),
          headline: z.string().max(255).nullable().optional(),
          bio: z.string().max(5000).nullable().optional(),
          showInDirectory: z.boolean().optional(),
          fields: z.array(s.ProfileFieldInput).max(50).optional(),
          timezone: z.string().min(1).max(64).nullable().optional().describe("IANA time zone I pick (device reports stop changing it); null: follow the device again"),
          language: s.CommunityLanguage.nullable().optional().describe("My language; null: the community default"),
        }),
      )
      .output(s.MyProfile),
    setTimezone: oc
      .route({ method: "PUT", path: "/me/timezone", summary: "Report the device's time zone (ignored while I picked one in my profile); returns the zone in effect" })
      .input(z.object({ timezone: z.string().min(1).max(64) }))
      .output(z.object({ timezone: z.string() })),
    communities: oc
      .route({ method: "GET", path: "/me/communities", summary: "Communities I belong to (active or awaiting approval) and the one this session works in (signed-in people only)" })
      .output(z.object({ items: z.array(s.MyCommunity), activeCommunityId: s.Uuid })),
    switchCommunity: oc
      .route({ method: "PUT", path: "/me/active-community", summary: "Work in another community I belong to, on this device only (signed-in people only)" })
      .input(z.object({ communityId: s.Uuid }))
      .output(s.ActiveCommunity),
    accountDeletion: oc
      .route({ method: "GET", path: "/me/account-deletion", summary: "What deleting my account would do: my sign-in email and the communities where I am the only admin (signed-in people only)", tags: ["web-only"] })
      .output(s.AccountDeletionCheck),
    deleteAccount: oc
      .route({
        method: "POST",
        path: "/me/account-deletion",
        summary:
          "Delete my account for good (signed-in people only): signs out every device, removes my sign-in methods, profile, devices and preferences in every community; my posts, comments and messages stay, shown as a deleted member; orders are kept for the law with my email removed. Refused while I am a community's only admin",
        tags: ["web-only"],
      })
      .input(z.object({ confirmEmail: z.string().trim().min(1).max(320).describe("My sign-in email, typed again to confirm") }))
      .output(z.object({ deleted: z.literal(true) })),
  },
  communities: {
    join: oc
      .route({ method: "POST", path: "/communities/join", summary: "Join another community by its slug or an invite code, under its join rules, and switch to it (signed-in people only)" })
      .input(
        z
          .object({ slug: z.string().trim().min(1).max(100).optional(), inviteToken: z.string().trim().min(1).max(100).optional() })
          .refine((v) => v.slug || v.inviteToken, "A community slug or an invite code is required"),
      )
      .output(s.ActiveCommunity.extend({ communityId: s.Uuid, gainedSpaceIds: z.array(s.Uuid) }).omit({ activeCommunityId: true })),
  },
  bookmarks: {
    save: oc
      .route({ method: "PUT", path: "/me/bookmarks/{kind}/{id}", summary: "Save a post, comment, event, lesson or chat message I can read (private to me; saving twice is fine)" })
      .input(z.object({ kind: s.SavedKind, id: s.Uuid }))
      .output(z.object({ bookmarked: z.boolean() })),
    unsave: oc
      .route({ method: "DELETE", path: "/me/bookmarks/{kind}/{id}", summary: "Remove a saved item" })
      .input(z.object({ kind: s.SavedKind, id: s.Uuid }))
      .output(z.object({ bookmarked: z.boolean() })),
    list: oc
      .route({ method: "GET", path: "/me/bookmarks", summary: "My saved items, newest first, those I can still read" })
      .input(
        z.object({
          type: z.enum(["all", ...s.SavedKind.options]).default("all"),
          cursor: z.string().max(100).optional().describe("`nextCursor` of the previous page"),
          limit: z.coerce.number().int().min(1).max(100).default(20),
        }),
      )
      .output(z.object({ items: z.array(s.SavedItem), nextCursor: z.string().nullable() })),
  },
  directory: {
    list: oc
      .route({
        method: "GET",
        path: "/directory",
        summary: "Member directory: search and filters that all must hold (members filter on public fields only); hidden members never appear; imported members who have not claimed their account are listed, marked unclaimed (claimedOnly leaves them out, for @mention suggestions)",
      })
      .input(s.Cursor.extend({ q: z.string().max(100).optional(), filters: z.array(s.DirectoryFilter).max(10).optional(), claimedOnly: z.stringbool().optional() }))
      .output(s.page(s.DirectoryMember)),
    nearby: oc
      .route({ method: "GET", path: "/directory/nearby", summary: "Members nearest a point (default: my own location), from location fields" })
      .input(
        z.object({
          lat: z.coerce.number().min(-90).max(90).optional(),
          lng: z.coerce.number().min(-180).max(180).optional(),
          radiusKm: z.coerce.number().positive().max(20000).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
        }),
      )
      .output(z.object({ origin: z.object({ lat: z.number(), lng: z.number() }).nullable(), items: z.array(s.NearbyMember) })),
    settings: oc
      .route({ method: "GET", path: "/directory/settings", summary: "Filters I can use and the default ones" })
      .output(s.DirectorySettings),
    updateSettings: oc
      .route({ method: "PUT", path: "/directory/settings", summary: "Default directory filters (admins)" })
      .input(z.object({ defaultFilters: z.array(z.string().max(64)).max(20) }))
      .output(s.DirectorySettings),
  },
  profileFields: {
    list: oc
      .route({ method: "GET", path: "/profile-fields", summary: "Custom profile fields (admin-only ones for admins)" })
      .output(z.object({ items: z.array(s.ProfileField) })),
    create: oc
      .route({ method: "POST", path: "/profile-fields", summary: "Add a profile field (admins, or agents with profileFields.write)" })
      .input(s.ProfileFieldSettings.extend({ type: s.ProfileFieldType }))
      .output(s.ProfileField),
    update: oc
      .route({ method: "PATCH", path: "/profile-fields/{fieldId}", summary: "Change a field's label, options and settings (not its type)" })
      .input(s.ProfileFieldSettings.partial().extend({ fieldId: s.Uuid }))
      .output(s.ProfileField),
    delete: oc
      .route({ method: "DELETE", path: "/profile-fields/{fieldId}", summary: "Delete a field and every member's value" })
      .input(z.object({ fieldId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    reorder: oc
      .route({ method: "PUT", path: "/profile-fields/order", summary: "Order of fields on profiles and forms" })
      .input(z.object({ fieldIds: z.array(s.Uuid).max(100) }))
      .output(z.object({ items: z.array(s.ProfileField) })),
    askMembers: oc
      .route({ method: "POST", path: "/profile-fields/{fieldId}/ask-members", summary: "Notify members who have not filled in this field" })
      .input(z.object({ fieldId: s.Uuid }))
      .output(z.object({ notified: z.number().int() })),
  },
  memberTags: {
    list: oc
      .route({ method: "GET", path: "/member-tags", summary: "Member tags (admin-only ones for admins)" })
      .output(z.object({ items: z.array(s.MemberTag) })),
    create: oc
      .route({ method: "POST", path: "/member-tags", summary: "Create a member tag (admins, or agents with memberTags.write)" })
      .input(s.MemberTagInput)
      .output(s.MemberTag),
    update: oc
      .route({ method: "PATCH", path: "/member-tags/{tagId}", summary: "Edit a member tag" })
      .input(s.MemberTagInput.partial().extend({ tagId: s.Uuid, position: z.number().int().min(0).max(1000).optional() }))
      .output(s.MemberTag),
    delete: oc
      .route({ method: "DELETE", path: "/member-tags/{tagId}", summary: "Delete a member tag" })
      .input(z.object({ tagId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    members: oc
      .route({ method: "GET", path: "/member-tags/{tagId}/members", summary: "Members with this tag" })
      .input(s.Cursor.extend({ tagId: s.Uuid }))
      .output(z.object({ items: z.array(z.object({ actor: s.ActorSummary, assignedAt: z.date() })) })),
    assign: oc
      .route({ method: "POST", path: "/member-tags/{tagId}/members", summary: "Give members the tag, by id or handle" })
      .input(z.object({ tagId: s.Uuid, actorIds: z.array(s.Uuid).max(100).optional(), handles: z.array(z.string().min(1).max(100)).max(100).optional() }))
      .output(z.object({ ok: z.literal(true) })),
    unassign: oc
      .route({ method: "DELETE", path: "/member-tags/{tagId}/members/{actorId}", summary: "Take the tag away from a member" })
      .input(z.object({ tagId: s.Uuid, actorId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
  },
  gamification: {
    get: oc
      .route({ method: "GET", path: "/gamification", summary: "The nine levels (names, points, what each unlocks, members at each) and my points" })
      .output(s.Gamification),
    leaderboard: oc
      .route({
        method: "GET",
        path: "/leaderboard",
        summary: "Points from likes received in the last 7 or 30 days or all time; admins, agents and members hidden from the directory are not ranked",
      })
      .input(z.object({ window: s.LeaderboardWindow.default("30d"), limit: z.coerce.number().int().min(1).max(100).default(10) }))
      .output(
        z.object({
          window: s.LeaderboardWindow,
          items: z.array(s.LeaderboardEntry),
          /** The viewer's own place; null when they are not ranked (admin, agent, hidden, or no points in the window). */
          me: s.LeaderboardEntry.nullable(),
        }),
      ),
    updateSettings: oc
      .route({ method: "PUT", path: "/gamification/settings", summary: "Rename levels and change their point thresholds (admins)" })
      .input(
        z.object({
          levels: z
            .array(z.object({ name: z.string().trim().max(40).nullable(), minPoints: z.number().int().min(0).max(10_000_000) }))
            .length(9)
            .optional()
            .describe("All nine levels in order; level 1 starts at 0 points and each needs more than the one before"),
        }),
      )
      .output(s.Gamification),
    resetPoints: oc
      .route({ method: "POST", path: "/gamification/reset", summary: "Reset points to 0 for one member or everyone (human admins)" })
      .input(z.object({ actorId: s.Uuid.optional().describe("Omit to reset everyone in the community") }))
      .output(z.object({ ok: z.literal(true), members: z.number().int() })),
  },
  spaces: {
    list: oc
      .route({ method: "GET", path: "/spaces", summary: "Spaces the viewer can see (secret ones only for members and staff), with sidebar placement" })
      .output(z.object({ sidebarJoinedOnly: z.boolean(), groups: z.array(s.SidebarGroup), spaces: z.array(s.Space) })),
    get: oc
      .route({ method: "GET", path: "/spaces/{spaceId}", summary: "A space; for non-members of a private space, its lock screen" })
      .input(z.object({ spaceId: s.Uuid }))
      .output(s.SpaceDetail),
    markRead: oc
      .route({ method: "POST", path: "/spaces/{spaceId}/read", summary: "Mark a space read: its unread count restarts from now" })
      .input(z.object({ spaceId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    join: oc
      .route({ method: "POST", path: "/spaces/{spaceId}/join", summary: "Join an open space (private spaces take a request)" })
      .input(z.object({ spaceId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    leave: oc
      .route({ method: "POST", path: "/spaces/{spaceId}/leave", summary: "Leave a space (not one held through an access group)" })
      .input(z.object({ spaceId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    members: oc
      .route({ method: "GET", path: "/spaces/{spaceId}/members", summary: "Members of a space the viewer can read" })
      .input(s.Cursor.extend({ spaceId: s.Uuid }))
      .output(s.page(s.SpaceMember)),
    addMembers: oc
      .route({ method: "POST", path: "/spaces/{spaceId}/members", summary: "Add members (human community admins or space admins)" })
      .input(z.object({ spaceId: s.Uuid, actorIds: z.array(s.Uuid).min(1).max(100), role: z.enum(["admin", "moderator", "member"]).optional() }))
      .output(z.object({ ok: z.literal(true) })),
    removeMember: oc
      .route({ method: "DELETE", path: "/spaces/{spaceId}/members/{actorId}", summary: "Remove a member; private spaces cannot be rejoined by themselves" })
      .input(z.object({ spaceId: s.Uuid, actorId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    create: oc
      .route({ method: "POST", path: "/spaces", summary: "Create a space (admins, or agents with spaces.manage)" })
      .input(
        z.object({
          name: z.string().trim().min(1).max(100),
          type: s.SpaceType.default("posts"),
          visibility: s.SpaceVisibility.default("open"),
          slug: z.string().trim().min(1).max(60).optional(),
          emoji: z.string().max(16).nullable().optional(),
          description: z.string().max(2000).nullable().optional(),
          groupId: s.Uuid.nullable().optional(),
          hiddenFromSidebar: z.boolean().optional(),
          acceptsJoinRequests: z.boolean().optional(),
          writeMinLevel: z.number().int().min(1).max(9).optional().describe("Posting or chatting unlocks at this level (1: everyone)"),
          postSettings: s.PostSettings.partial().optional(),
          chatSettings: s.ChatSettings.partial().optional(),
          eventSettings: s.EventSettings.partial().optional(),
        }),
      )
      .output(s.SpaceDetail),
    update: oc
      .route({ method: "PATCH", path: "/spaces/{spaceId}", summary: "Edit a space; moving groups re-applies dynamic access groups" })
      .input(
        z.object({
          spaceId: s.Uuid,
          name: z.string().trim().min(1).max(100).optional(),
          slug: z.string().trim().min(1).max(60).optional(),
          emoji: z.string().max(16).nullable().optional(),
          description: z.string().max(2000).nullable().optional(),
          visibility: s.SpaceVisibility.optional(),
          groupId: s.Uuid.nullable().optional(),
          hiddenFromSidebar: z.boolean().optional(),
          acceptsJoinRequests: z.boolean().optional(),
          writeMinLevel: z.number().int().min(1).max(9).optional().describe("Posting or chatting unlocks at this level (1: everyone)"),
          postSettings: s.PostSettings.partial().optional(),
          chatSettings: s.ChatSettings.partial().optional(),
          eventSettings: s.EventSettings.partial().optional(),
        }),
      )
      .output(s.SpaceDetail),
    delete: oc
      .route({ method: "DELETE", path: "/spaces/{spaceId}", summary: "Move a space to the trash (restorable for 30 days)" })
      .input(z.object({ spaceId: s.Uuid }))
      .output(z.object({ ok: z.literal(true), restorableUntil: z.date() })),
    restore: oc
      .route({ method: "POST", path: "/spaces/{spaceId}/restore", summary: "Restore a deleted space within 30 days" })
      .input(z.object({ spaceId: s.Uuid }))
      .output(s.SpaceDetail),
    deleted: oc
      .route({ method: "GET", path: "/deleted-spaces", summary: "Spaces in the trash (admins)" })
      .output(z.object({ items: z.array(s.DeletedSpace) })),
    reorder: oc
      .route({ method: "PUT", path: "/spaces/order", summary: "Order spaces within a group (or ungrouped), moving them there" })
      .input(z.object({ groupId: s.Uuid.nullable(), spaceIds: z.array(s.Uuid).max(500) }))
      .output(z.object({ ok: z.literal(true) })),
    updateSidebarSettings: oc
      .route({ method: "PUT", path: "/sidebar-settings", summary: "Community-wide: list only joined spaces in the sidebar (admins)" })
      .input(z.object({ joinedOnly: z.boolean() }))
      .output(z.object({ joinedOnly: z.boolean() })),
    requestJoin: oc
      .route({ method: "POST", path: "/spaces/{spaceId}/join-requests", summary: "Ask to join a private space" })
      .input(z.object({ spaceId: s.Uuid, message: z.string().max(1000).optional() }))
      .output(s.SpaceJoinRequest),
    withdrawJoinRequest: oc
      .route({ method: "DELETE", path: "/spaces/{spaceId}/join-requests/mine", summary: "Take back my pending request" })
      .input(z.object({ spaceId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    myJoinRequest: oc
      .route({ method: "GET", path: "/spaces/{spaceId}/join-requests/mine", summary: "My latest request to join this space" })
      .input(z.object({ spaceId: s.Uuid }))
      .output(z.object({ request: s.SpaceJoinRequest.nullable() })),
    joinRequests: oc
      .route({ method: "GET", path: "/space-join-requests", summary: "Requests to join private spaces the viewer moderates (or all, for community staff)" })
      .input(s.Cursor.extend({ status: z.enum(["pending", "approved", "rejected"]).default("pending"), spaceId: s.Uuid.optional() }))
      .output(s.page(s.SpaceJoinRequestForReview)),
    reviewJoinRequest: oc
      .route({ method: "POST", path: "/space-join-requests/{requestId}/review", summary: "Approve or reject (human space or community moderators)" })
      .input(
        z.object({
          requestId: s.Uuid,
          decision: z.enum(["approve", "reject"]),
          note: z.string().max(1000).optional(),
          /** Days before the member may ask again; null forbids it. Default 30. */
          reapplyAfterDays: z.number().int().min(0).max(3650).nullable().optional(),
        }),
      )
      .output(z.object({ ok: z.literal(true) })),
  },
  /** Courses: spaces of type `course` with sections and lessons. A course's id is its space's id. */
  courses: {
    list: oc
      .route({ method: "GET", path: "/courses", summary: "Courses I can see (secret ones only for their members), with my progress; `mine`: enrolled" })
      .input(z.object({ filter: z.enum(["all", "mine"]).default("all") }))
      .output(z.object({ items: z.array(s.CourseCard) })),
    get: oc
      .route({ method: "GET", path: "/courses/{courseId}", summary: "A course: settings, my enrollment and progress, sections and lessons with locks; a lock card for private ones" })
      .input(z.object({ courseId: s.Uuid }))
      .output(s.CourseDetail),
    create: oc
      .route({ method: "POST", path: "/courses", summary: "Create a course (a course space; admins). The person creating it becomes its instructor" })
      .input(
        s.CourseSettings.partial().extend({
          name: z.string().trim().min(1).max(100),
          description: z.string().max(2000).nullable().optional(),
          emoji: z.string().max(16).nullable().optional(),
          visibility: s.SpaceVisibility.default("open"),
          groupId: s.Uuid.nullable().optional(),
          coverUrl: s.FileUrl.nullable().optional(),
        }).merge(s.CourseSalesPageInput),
      )
      .output(s.CourseDetail),
    update: oc
      .route({ method: "PATCH", path: "/courses/{courseId}", summary: "Course card and rules: access, sequence, watch rule, drip (instructors and admins, people)" })
      .input(
        s.CourseSettings.partial().extend({
          courseId: s.Uuid,
          name: z.string().trim().min(1).max(100).optional(),
          description: z.string().max(2000).nullable().optional(),
          emoji: z.string().max(16).nullable().optional(),
          coverUrl: s.FileUrl.nullable().optional(),
        }).merge(s.CourseSalesPageInput),
      )
      .output(s.CourseDetail),
    enroll: oc
      .route({ method: "POST", path: "/courses/{courseId}/enroll", summary: "Start a course I may take (private courses need a grant)" })
      .input(z.object({ courseId: s.Uuid }))
      .output(s.CourseDetail),
    search: oc
      .route({ method: "GET", path: "/course-lessons/search", summary: "Full-text search over lesson titles, text and transcripts; only lessons I can open" })
      .input(z.object({ q: z.string().trim().min(1).max(200), courseId: s.Uuid.optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }))
      .output(z.object({ items: z.array(s.LessonSearchHit) })),
    createSection: oc
      .route({ method: "POST", path: "/courses/{courseId}/sections", summary: "Add a section, optionally dripped (N days after the drip date, ≤ 999, or a fixed date)" })
      .input(z.object({ courseId: s.Uuid, title: z.string().trim().min(1).max(200), drip: s.SectionDrip.optional(), dripDays: z.number().int().min(0).max(999).nullable().optional(), dripAt: s.DateTimeInput.nullable().optional() }))
      .output(s.SectionInfo),
    updateSection: oc
      .route({ method: "PATCH", path: "/course-sections/{sectionId}", summary: "Rename a section or change its drip" })
      .input(z.object({ sectionId: s.Uuid, title: z.string().trim().min(1).max(200).optional(), drip: s.SectionDrip.optional(), dripDays: z.number().int().min(0).max(999).nullable().optional(), dripAt: s.DateTimeInput.nullable().optional() }))
      .output(s.SectionInfo),
    deleteSection: oc
      .route({ method: "DELETE", path: "/course-sections/{sectionId}", summary: "Delete an empty section" })
      .input(z.object({ sectionId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    reorderSections: oc
      .route({ method: "PUT", path: "/courses/{courseId}/sections/order", summary: "Order the sections" })
      .input(z.object({ courseId: s.Uuid, sectionIds: z.array(s.Uuid).max(200) }))
      .output(z.object({ ok: z.literal(true) })),
    lesson: oc
      .route({ method: "GET", path: "/course-lessons/{lessonId}", summary: "A lesson; locked ones come without content and with the reason" })
      .input(z.object({ lessonId: s.Uuid }))
      .output(s.LessonDetail),
    createLesson: oc
      .route({ method: "POST", path: "/course-sections/{sectionId}/lessons", summary: "Add a lesson (a draft). Agents with a TA role and courses.write draft lessons too" })
      .input(
        z.object({
          sectionId: s.Uuid,
          title: z.string().trim().min(1).max(300),
          blocks: z.array(s.LessonBlockInput).max(200).optional(),
          resources: z.array(s.LessonResourceInput).max(50).optional(),
          isPreview: z.boolean().optional(),
          discussionPostId: s.Uuid.nullable().optional(),
          durationSeconds: z.number().int().min(0).max(100_000).nullable().optional().describe("Lesson length shown in the outline; null: from the video blocks"),
          thumbnailUrl: s.FileUrl.nullable().optional().describe("Outline thumbnail (upload with purpose cover)"),
        }),
      )
      .output(s.LessonDetail),
    updateLesson: oc
      .route({ method: "PATCH", path: "/course-lessons/{lessonId}", summary: "Edit a lesson: title, blocks, resources, free preview, discussion post, duration, thumbnail (agents: drafts only)" })
      .input(
        z.object({
          lessonId: s.Uuid,
          title: z.string().trim().min(1).max(300).optional(),
          blocks: z.array(s.LessonBlockInput).max(200).optional(),
          resources: z.array(s.LessonResourceInput).max(50).optional(),
          isPreview: z.boolean().optional(),
          discussionPostId: s.Uuid.nullable().optional(),
          durationSeconds: z.number().int().min(0).max(100_000).nullable().optional().describe("Lesson length shown in the outline; null: from the video blocks"),
          thumbnailUrl: s.FileUrl.nullable().optional().describe("Outline thumbnail (upload with purpose cover)"),
        }),
      )
      .output(s.LessonDetail),
    setTranscript: oc
      .route({ method: "PUT", path: "/course-lessons/{lessonId}/blocks/{blockId}/transcript", summary: "Set a video or embed block's transcript (pasted or uploaded text)" })
      .input(z.object({ lessonId: s.Uuid, blockId: z.string().min(1).max(64), transcript: z.string().max(200_000).nullable() }))
      .output(s.LessonDetail),
    deleteLesson: oc
      .route({ method: "DELETE", path: "/course-lessons/{lessonId}", summary: "Delete a lesson" })
      .input(z.object({ lessonId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    reorderLessons: oc
      .route({ method: "PUT", path: "/course-sections/{sectionId}/lessons/order", summary: "Put lessons in a section in this order (moving them there)" })
      .input(z.object({ sectionId: s.Uuid, lessonIds: z.array(s.Uuid).max(500) }))
      .output(z.object({ ok: z.literal(true) })),
    publish: oc
      .route({ method: "POST", path: "/courses/{courseId}/publish", summary: "Publish or unpublish lessons in bulk (people only)" })
      .input(z.object({ courseId: s.Uuid, lessonIds: z.array(s.Uuid).min(1).max(500), publish: z.boolean().default(true) }))
      .output(z.object({ ok: z.literal(true), changed: z.number().int() })),
    createDiscussion: oc
      .route({ method: "POST", path: "/course-lessons/{lessonId}/discussion", summary: "Open a discussion post for the lesson in a post space and bind it" })
      .input(z.object({ lessonId: s.Uuid, spaceId: s.Uuid }))
      .output(s.LessonDetail),
    complete: oc
      .route({ method: "POST", path: "/course-lessons/{lessonId}/complete", summary: "Mark a lesson complete (\"Complete and continue\"); returns the next lesson" })
      .input(z.object({ lessonId: s.Uuid }))
      .output(s.LessonProgressResult),
    uncomplete: oc
      .route({ method: "DELETE", path: "/course-lessons/{lessonId}/complete", summary: "Take back a completion" })
      .input(z.object({ lessonId: s.Uuid }))
      .output(s.LessonProgressResult),
    watch: oc
      .route({ method: "POST", path: "/course-lessons/{lessonId}/watch", summary: "Report video progress; `ended` completes the lesson unless the watch rule is unmet" })
      .input(
        z.object({
          lessonId: s.Uuid,
          percent: z.number().min(0).max(100),
          ended: z.boolean().optional(),
          durationSeconds: z.number().min(0).max(100_000).optional().describe("The video's length as the player reads it; fills the lesson's duration once when it has none"),
        }),
      )
      .output(s.LessonProgressResult),
    members: oc
      .route({ method: "GET", path: "/courses/{courseId}/members", summary: "Roster with roles and progress (instructors, TAs, admins)" })
      .input(z.object({ courseId: s.Uuid, role: s.CourseRole.optional() }))
      .output(z.object({ items: z.array(s.CourseMember) })),
    addMembers: oc
      .route({ method: "POST", path: "/courses/{courseId}/members", summary: "Grant the course or give a course role (instructors and admins, people). Agents can be TAs" })
      .input(z.object({ courseId: s.Uuid, actorIds: z.array(s.Uuid).min(1).max(100), role: s.CourseRole.optional() }))
      .output(z.object({ ok: z.literal(true) })),
    updateMember: oc
      .route({ method: "PATCH", path: "/courses/{courseId}/members/{actorId}", summary: "Change a course role, or release all content for one member" })
      .input(z.object({ courseId: s.Uuid, actorId: s.Uuid, role: s.CourseRole.optional(), unlockAll: z.boolean().optional() }))
      .output(z.object({ ok: z.literal(true) })),
    removeMember: oc
      .route({ method: "DELETE", path: "/courses/{courseId}/members/{actorId}", summary: "Take the course away from a member (progress is kept)" })
      .input(z.object({ courseId: s.Uuid, actorId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
  },
  /**
   * Cohorts (#14): runs of a course with dates, weekly modules, their own events and a discussion space. Enrolling
   * grants the course for the run, adds the student to the run's spaces and invites them to every event of the run;
   * removal takes all of it back. Refunds need payments (not built): the run only records its policy text.
   */
  courseRuns: {
    list: oc
      .route({ method: "GET", path: "/courses/{courseId}/runs", summary: "A course's runs (cohorts), soonest first, with seats left and my place in each" })
      .input(z.object({ courseId: s.Uuid }))
      .output(z.object({ items: z.array(s.CourseRunSummary), canManage: z.boolean() })),
    mine: oc
      .route({ method: "GET", path: "/me/course-runs", summary: "Runs I am in, waiting for or applying to" })
      .output(z.object({ items: z.array(s.CourseRunSummary) })),
    get: oc
      .route({ method: "GET", path: "/course-runs/{runId}", summary: "A run: weekly timeline (modules, events, replays), my place, calendar feed and discussion space (members), my reflections" })
      .input(z.object({ runId: s.Uuid }))
      .output(s.CourseRunDetail),
    create: oc
      .route({ method: "POST", path: "/courses/{courseId}/runs", summary: "Create a run (instructors and admins, people): weeks, a secret discussion space and event space, the teaching team" })
      .input(
        z.object({
          courseId: s.Uuid,
          title: z.string().trim().min(1).max(100),
          startsAt: s.DateTimeInput,
          endsAt: s.DateTimeInput,
          timezone: z.string().min(1).max(64).describe("IANA time zone, e.g. Asia/Shanghai"),
          admission: s.RunAdmission.default("open"),
          capacity: z.number().int().min(1).max(100000).nullable().optional(),
          enrollmentOpen: z.boolean().optional(),
          applicationQuestions: z.array(s.RunQuestionInput).max(10).optional(),
          refundPolicy: z.string().max(5000).nullable().optional().describe("Shown to students; not enforced (payments are not built)"),
        }),
      )
      .output(s.CourseRunDetail),
    update: oc
      .route({ method: "PATCH", path: "/course-runs/{runId}", summary: "Change a run's dates, admission, capacity (more seats let the waitlist in), questions, reflection and survey forms, refund policy text" })
      .input(
        z.object({
          runId: s.Uuid,
          title: z.string().trim().min(1).max(100).optional(),
          startsAt: s.DateTimeInput.optional(),
          endsAt: s.DateTimeInput.optional(),
          timezone: z.string().min(1).max(64).optional(),
          admission: s.RunAdmission.optional(),
          capacity: z.number().int().min(1).max(100000).nullable().optional(),
          enrollmentOpen: z.boolean().optional(),
          applicationQuestions: z.array(s.RunQuestionInput).max(10).optional(),
          forms: z.object({ goals: z.array(s.RunQuestionInput).max(10), midpoint: z.array(s.RunQuestionInput).max(10), final: z.array(s.RunQuestionInput).max(10), survey: z.array(s.RunQuestionInput).max(10) }).partial().optional(),
          refundPolicy: z.string().max(5000).nullable().optional(),
        }),
      )
      .output(s.CourseRunDetail),
    setWeeks: oc
      .route({ method: "PUT", path: "/course-runs/{runId}/weeks", summary: "The weekly layout: each week's title, note and course sections (modules)" })
      .input(
        z.object({
          runId: s.Uuid,
          weeks: z
            .array(z.object({ number: z.number().int().min(1).max(52), title: z.string().max(200).nullable().optional(), description: z.string().max(2000).nullable().optional(), sectionIds: z.array(s.Uuid).max(50).optional() }))
            .max(52),
        }),
      )
      .output(s.CourseRunDetail),
    createEvent: oc
      .route({ method: "POST", path: "/course-runs/{runId}/events", summary: "Add an event to the run (its event space), optionally on a week; members are invited when it is published, late enrollees too" })
      .input(
        EventFields.extend({
          runId: s.Uuid,
          weekId: s.Uuid.nullable().optional(),
          title: z.string().trim().min(1).max(255),
          body: s.RichText,
          coverUrl: s.FileUrl.nullable().optional(),
          draft: z.boolean().optional(),
          publishAt: s.DateTimeInput.optional(),
          recurrence: s.RecurrenceRule.nullable().optional(),
          defaultReminder: z.boolean().default(true),
          reminders: z.array(s.EventReminderInput).max(20).optional(),
        }),
      )
      .output(s.EventDetail),
    attachEvent: oc
      .route({ method: "PUT", path: "/course-runs/{runId}/events/{eventId}", summary: "Attach one of the run's events to a week (null: placed by its date)" })
      .input(z.object({ runId: s.Uuid, eventId: s.Uuid, weekId: s.Uuid.nullable() }))
      .output(s.CourseRunDetail),
    enroll: oc
      .route({ method: "POST", path: "/course-runs/{runId}/enroll", summary: "Enroll in an open run: in while seats last (course, discussion space, every event invitation), else the waitlist" })
      .input(z.object({ runId: s.Uuid }))
      .output(s.CourseRunDetail),
    apply: oc
      .route({ method: "POST", path: "/course-runs/{runId}/applications", summary: "Apply to a run that takes applications; its instructors decide" })
      .input(z.object({ runId: s.Uuid, answers: z.array(s.RunAnswerInput).max(10) }))
      .output(s.CourseRunDetail),
    leave: oc
      .route({ method: "POST", path: "/course-runs/{runId}/leave", summary: "Leave a run, withdraw my application or leave the waitlist (a freed seat goes to the waitlist)" })
      .input(z.object({ runId: s.Uuid }))
      .output(s.CourseRunDetail),
    members: oc
      .route({ method: "GET", path: "/course-runs/{runId}/members", summary: "Roster, waitlist (in order) and applications with answers and agent suggestions (those who teach)" })
      .input(z.object({ runId: s.Uuid, status: s.RunMemberStatus.optional() }))
      .output(z.object({ items: z.array(s.CourseRunMember) })),
    addMembers: oc
      .route({ method: "POST", path: "/course-runs/{runId}/members", summary: "Put members in the run by hand: students (bypasses capacity), instructors or TAs (an agent can be a TA)" })
      .input(z.object({ runId: s.Uuid, actorIds: z.array(s.Uuid).min(1).max(100), role: s.CourseRole.optional() }))
      .output(z.object({ ok: z.literal(true) })),
    removeMember: oc
      .route({ method: "DELETE", path: "/course-runs/{runId}/members/{actorId}", summary: "Remove someone: the course grant, the run's spaces and every event invitation and RSVP go; the waitlist moves up" })
      .input(z.object({ runId: s.Uuid, actorId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    suggestApplication: oc
      .route({ method: "POST", path: "/course-runs/{runId}/applications/{actorId}/suggestion", summary: "Recommend approving or rejecting an application (agent TAs with courseRuns.suggest); a person decides" })
      .input(z.object({ runId: s.Uuid, actorId: s.Uuid, verdict: z.enum(["approve", "reject"]), reason: z.string().trim().min(1).max(1000) }))
      .output(z.object({ ok: z.literal(true) })),
    reviewApplication: oc
      .route({ method: "POST", path: "/course-runs/{runId}/applications/{actorId}/review", summary: "Approve (in while seats last, else the waitlist) or reject an application (instructors and admins, people)" })
      .input(z.object({ runId: s.Uuid, actorId: s.Uuid, decision: z.enum(["approve", "reject"]), note: z.string().max(1000).nullable().optional() }))
      .output(z.object({ ok: z.literal(true), status: z.enum(["enrolled", "waitlisted", "rejected"]) })),
    addSeats: oc
      .route({ method: "POST", path: "/course-runs/{runId}/seats", summary: "Bulk seats (company runs): enroll a list of emails; new emails become invited members who get an email to claim their seat (admins)" })
      .input(z.object({ runId: s.Uuid, invitees: z.array(z.object({ email: z.string().max(320), name: z.string().max(100).nullable().optional() })).min(1).max(500) }))
      .output(
        z.object({
          enrolled: z.array(z.string()),
          invited: z.array(z.string()),
          skipped: z.array(z.object({ email: z.string(), reason: z.enum(["invalid", "duplicate", "inactive", "already_enrolled", "other_run"]) })),
          undelivered: z.array(z.string()),
        }),
      ),
    respond: oc
      .route({ method: "PUT", path: "/course-runs/{runId}/responses/{kind}", summary: "Answer a reflection (goals, mid-point, final) or the end-of-course survey; students, revisable" })
      .input(z.object({ runId: s.Uuid, kind: s.RunFormKind, answers: z.array(s.RunAnswerInput).max(10) }))
      .output(s.CourseRunDetail),
    responses: oc
      .route({ method: "GET", path: "/course-runs/{runId}/responses", summary: "Reflections and survey results with a summary per question, and agent summaries (those who teach)" })
      .input(z.object({ runId: s.Uuid }))
      .output(s.CourseRunResponses),
    suggestSummary: oc
      .route({ method: "POST", path: "/course-runs/{runId}/summaries", summary: "An agent TA's summary of the reflections, for instructors (a suggestion; needs courseRuns.suggest)" })
      .input(z.object({ runId: s.Uuid, body: z.string().trim().min(1).max(20000) }))
      .output(z.object({ id: s.Uuid })),
    decideSummary: oc
      .route({ method: "POST", path: "/course-runs/{runId}/summaries/{suggestionId}/decide", summary: "Keep or dismiss an agent's reflections summary (people who teach)" })
      .input(z.object({ runId: s.Uuid, suggestionId: s.Uuid, decision: z.enum(["keep", "dismiss"]) }))
      .output(z.object({ ok: z.literal(true) })),
    recap: oc
      .route({ method: "POST", path: "/course-runs/{runId}/events/{eventId}/recap", summary: "After an event ends, post its recap to the run's discussion as the agent (summarizer agents with courseRuns.recap and a TA role)" })
      .input(z.object({ runId: s.Uuid, eventId: s.Uuid, body: z.string().trim().min(1).max(20000) }))
      .output(z.object({ messageId: s.Uuid, roomId: s.Uuid, spaceId: s.Uuid })),
  },
  /**
   * Running a course (#13): quizzes and assignments (blocks in lessons), feedback (agent TAs draft it, a person
   * sends it), the instructor's progress view and CSV, behind-schedule reminders and certificates.
   */
  courseOps: {
    attemptQuiz: oc
      .route({ method: "POST", path: "/course-lessons/{lessonId}/quizzes/{blockId}/attempts", summary: "Answer a quiz block; returns the score, pass or fail, attempts left, and right answers when the quiz gives instant feedback" })
      .input(z.object({ lessonId: s.Uuid, blockId: z.string().min(1).max(64), answers: z.array(s.QuizAnswer).max(100) }))
      .output(s.QuizAttemptResult),
    resetQuiz: oc
      .route({ method: "DELETE", path: "/course-lessons/{lessonId}/quizzes/{blockId}/attempts/{actorId}", summary: "Clear a student's attempts so they can take the quiz again (people who teach)" })
      .input(z.object({ lessonId: s.Uuid, blockId: z.string().min(1).max(64), actorId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    assignment: oc
      .route({ method: "GET", path: "/course-lessons/{lessonId}/assignments/{blockId}", summary: "An assignment block: my submission (or draft) and the submissions I may see (classmates' for peer review, or all for those who teach)" })
      .input(z.object({ lessonId: s.Uuid, blockId: z.string().min(1).max(64) }))
      .output(s.AssignmentView),
    saveSubmission: oc
      .route({ method: "PUT", path: "/course-lessons/{lessonId}/assignments/{blockId}/submission", summary: "Autosave my draft, or submit it (`submit`); a submitted one is changed only by submitting again" })
      .input(z.object({ lessonId: s.Uuid, blockId: z.string().min(1).max(64), body: s.RichText, submit: z.boolean().optional() }))
      .output(s.Submission),
    submission: oc
      .route({ method: "GET", path: "/assignment-submissions/{submissionId}", summary: "One submission with its feedback and comments (agent drafts only for those who teach)" })
      .input(z.object({ submissionId: s.Uuid }))
      .output(s.Submission),
    submissions: oc
      .route({ method: "GET", path: "/courses/{courseId}/submissions", summary: "Submissions to review (instructors and TAs, agents included), newest first, with feedback and agent drafts" })
      .input(
        z.object({
          courseId: s.Uuid,
          status: z.enum(["submitted", "reviewed", "drafts", "all"]).default("all").describe("drafts: submissions with agent feedback drafts waiting for a person"),
          lessonId: s.Uuid.optional(),
        }),
      )
      .output(z.object({ items: z.array(s.Submission) })),
    setSubmissionStatus: oc
      .route({ method: "PATCH", path: "/assignment-submissions/{submissionId}", summary: "Mark a submission reviewed, or back to submitted (people who teach)" })
      .input(z.object({ submissionId: s.Uuid, status: z.enum(["submitted", "reviewed"]) }))
      .output(s.Submission),
    comment: oc
      .route({
        method: "POST",
        path: "/assignment-submissions/{submissionId}/comments",
        summary: "Feedback (instructors and TAs; marks it reviewed) or a comment (the author, or classmates when submissions are shared). An agent TA's feedback is a draft a person approves",
      })
      .input(z.object({ submissionId: s.Uuid, body: s.RichText }))
      .output(s.Submission),
    approveFeedback: oc
      .route({ method: "POST", path: "/submission-comments/{commentId}/approve", summary: "Send an agent TA's feedback draft, as written or edited (people who teach)" })
      .input(z.object({ commentId: s.Uuid, body: s.RichText.optional() }))
      .output(s.Submission),
    discardFeedback: oc
      .route({ method: "POST", path: "/submission-comments/{commentId}/discard", summary: "Discard an agent TA's feedback draft (people who teach)" })
      .input(z.object({ commentId: s.Uuid }))
      .output(s.Submission),
    progress: oc
      .route({ method: "GET", path: "/courses/{courseId}/progress", summary: "Every student × lesson: completion, quiz scores, assignment status; the funnel (where students get stuck) and the completion rate (those who teach)" })
      .input(z.object({ courseId: s.Uuid }))
      .output(s.CourseProgressReport),
    exportProgress: oc
      .route({ method: "GET", path: "/courses/{courseId}/progress/export", summary: "The progress view as CSV (UTF-8 with BOM)" })
      .input(z.object({ courseId: s.Uuid }))
      .output(z.object({ filename: z.string(), csv: z.string() })),
    behind: oc
      .route({ method: "GET", path: "/courses/{courseId}/behind", summary: "Students behind schedule and why: an overdue assignment, a week without activity, out of quiz attempts" })
      .input(z.object({ courseId: s.Uuid }))
      .output(z.object({ items: z.array(s.BehindStudent) })),
    nudges: oc
      .route({ method: "GET", path: "/courses/{courseId}/nudges", summary: "Reminders for students who are behind: suggested (by the worker or an agent TA), sent, dismissed" })
      .input(z.object({ courseId: s.Uuid, status: z.enum(["suggested", "sent", "dismissed"]).default("suggested") }))
      .output(z.object({ items: z.array(s.CourseNudge) })),
    nudge: oc
      .route({ method: "POST", path: "/courses/{courseId}/nudges", summary: "Remind students who are behind. People who teach send it; an agent TA's reminder is a suggestion a person sends" })
      .input(z.object({ courseId: s.Uuid, actorIds: z.array(s.Uuid).min(1).max(100), message: z.string().trim().max(1000).nullable().optional() }))
      .output(z.object({ items: z.array(s.CourseNudge) })),
    sendNudge: oc
      .route({ method: "POST", path: "/course-nudges/{nudgeId}/send", summary: "Send a suggested reminder, optionally reworded (people who teach)" })
      .input(z.object({ nudgeId: s.Uuid, message: z.string().trim().max(1000).nullable().optional() }))
      .output(s.CourseNudge),
    dismissNudge: oc
      .route({ method: "POST", path: "/course-nudges/{nudgeId}/dismiss", summary: "Dismiss a suggested reminder (people who teach)" })
      .input(z.object({ nudgeId: s.Uuid }))
      .output(s.CourseNudge),
    certificate: oc
      .route({ method: "GET", path: "/certificates/{code}", summary: "A certificate by its public code (also public, without signing in, at /api/public/certificates/{code})" })
      .input(z.object({ code: z.string().min(1).max(64) }))
      .output(s.PublicCertificate),
  },
  spaceGroups: {
    create: oc
      .route({ method: "POST", path: "/space-groups", summary: "Create a space group (admins)" })
      .input(z.object({ name: z.string().trim().min(1).max(100), hideFromNonMembers: z.boolean().optional() }))
      .output(s.SpaceGroup),
    update: oc
      .route({ method: "PATCH", path: "/space-groups/{spaceGroupId}", summary: "Rename, or hide from members in none of its spaces" })
      .input(z.object({ spaceGroupId: s.Uuid, name: z.string().trim().min(1).max(100).optional(), hideFromNonMembers: z.boolean().optional() }))
      .output(s.SpaceGroup),
    delete: oc
      .route({ method: "DELETE", path: "/space-groups/{spaceGroupId}", summary: "Delete an empty space group" })
      .input(z.object({ spaceGroupId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    reorder: oc
      .route({ method: "PUT", path: "/space-groups/order", summary: "Order space groups" })
      .input(z.object({ spaceGroupIds: z.array(s.Uuid).max(100) }))
      .output(z.object({ ok: z.literal(true) })),
  },
  access: {
    mine: oc
      .route({ method: "GET", path: "/me/access", summary: "My spaces with where access comes from, my access groups, and access history" })
      .output(s.MemberAccess),
    member: oc
      .route({ method: "GET", path: "/members/{actorId}/access", summary: "A member's access sources and history (admins)" })
      .input(z.object({ actorId: s.Uuid }))
      .output(s.MemberAccess),
  },
  accessGroups: {
    list: oc
      .route({ method: "GET", path: "/access-groups", summary: "Access groups (admins, or agents with accessGroups.read)" })
      .output(z.object({ items: z.array(s.AccessGroup) })),
    create: oc
      .route({ method: "POST", path: "/access-groups", summary: "Create an access group (admins, or agents with accessGroups.write)" })
      .input(
        z.object({
          name: z.string().trim().min(1).max(100),
          description: z.string().max(500).nullable().optional(),
          isDefault: z.boolean().optional(),
          spaceIds: z.array(s.Uuid).max(500).optional(),
          spaceGroupIds: z.array(s.Uuid).max(100).optional(),
        }),
      )
      .output(s.AccessGroup),
    update: oc
      .route({ method: "PATCH", path: "/access-groups/{accessGroupId}", summary: "Rename, describe, or make default" })
      .input(
        z.object({
          accessGroupId: s.Uuid,
          name: z.string().trim().min(1).max(100).optional(),
          description: z.string().max(500).nullable().optional(),
          isDefault: z.boolean().optional(),
        }),
      )
      .output(s.AccessGroup),
    delete: oc
      .route({ method: "DELETE", path: "/access-groups/{accessGroupId}", summary: "Delete; members lose spaces only this group gave" })
      .input(z.object({ accessGroupId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    setSpaces: oc
      .route({ method: "PUT", path: "/access-groups/{accessGroupId}/spaces", summary: "Set static spaces and dynamic space groups" })
      .input(z.object({ accessGroupId: s.Uuid, spaceIds: z.array(s.Uuid).max(500), spaceGroupIds: z.array(s.Uuid).max(100) }))
      .output(s.AccessGroup),
    members: oc
      .route({ method: "GET", path: "/access-groups/{accessGroupId}/members" })
      .input(s.Cursor.extend({ accessGroupId: s.Uuid }))
      .output(s.page(s.AccessGroupMember)),
    addMembers: oc
      .route({ method: "POST", path: "/access-groups/{accessGroupId}/members", summary: "Add members by id or handle; they get the group's spaces" })
      .input(
        z.object({
          accessGroupId: s.Uuid,
          actorIds: z.array(s.Uuid).max(100).optional(),
          handles: z.array(z.string().min(1).max(100)).max(100).optional(),
        }),
      )
      .output(s.AccessGroup),
    removeMember: oc
      .route({
        method: "DELETE",
        path: "/access-groups/{accessGroupId}/members/{actorId}",
        summary: "Remove a member; spaces joined manually or granted by another group are kept",
      })
      .input(z.object({ accessGroupId: s.Uuid, actorId: s.Uuid }))
      .output(z.object({ removedSpaceIds: z.array(s.Uuid) })),
  },
  members: {
    profile: oc
      .route({ method: "GET", path: "/members/{actorId}/profile", summary: "A member's (or agent's) profile: tags, online status, the profile fields the viewer may see, follows" })
      .input(z.object({ actorId: s.Uuid }))
      .output(s.MemberProfile),
    activity: oc
      .route({ method: "GET", path: "/members/{actorId}/activity", summary: "Their posts and comments the viewer can see, newest first" })
      .input(s.Cursor.extend({ actorId: s.Uuid }))
      .output(s.page(s.ProfileActivityItem)),
    heatmap: oc
      .route({ method: "GET", path: "/members/{actorId}/heatmap", summary: "Posts and comments per day over 12 months (what the viewer can see)" })
      .input(z.object({ actorId: s.Uuid }))
      .output(s.ActivityHeatmap),
    follow: oc
      .route({ method: "POST", path: "/members/{actorId}/follow", summary: "Follow a member: hear when they post" })
      .input(z.object({ actorId: s.Uuid }))
      .output(z.object({ following: z.boolean() })),
    unfollow: oc
      .route({ method: "DELETE", path: "/members/{actorId}/follow", summary: "Stop following a member" })
      .input(z.object({ actorId: s.Uuid }))
      .output(z.object({ following: z.boolean() })),
    setFields: oc
      .route({ method: "PUT", path: "/members/{actorId}/fields", summary: "Fill in a member's profile fields, admin-only ones included (human admins)" })
      .input(z.object({ actorId: s.Uuid, fields: z.array(s.ProfileFieldInput).min(1).max(50) }))
      .output(s.MemberProfile),
    list: oc
      .route({ method: "GET", path: "/members", summary: "Members with their joining state (admins, or agents with members.read)" })
      .input(s.Cursor.extend({ state: s.MemberState.optional() }))
      .output(s.page(s.MemberListItem)),
    importedHidden: oc
      .route({ method: "GET", path: "/members/imported/hidden", summary: "How many imported members who have not claimed their account are hidden from the directory because the import did not say whether they were listed (human admins)" })
      .output(z.object({ count: z.number().int() })),
    revealImported: oc
      .route({
        method: "POST",
        path: "/members/imported/reveal",
        summary: "List those members in the directory, marked \"Unclaimed\" (human admins only, audited; members the source explicitly hid stay hidden, and members decide for themselves once they claim)",
      })
      .input(z.object({}))
      .output(z.object({ revealed: z.number().int() })),
    setStatus: oc
      .route({ method: "PUT", path: "/members/{actorId}/status", summary: "Ban (optionally hiding their last 7 days of content) or reinstate a member (human admins)" })
      .input(
        z.object({
          actorId: s.Uuid,
          status: z.enum(["active", "banned"]),
          deleteRecentContent: z.boolean().optional().describe("Banning: soft-delete their posts, comments and chat messages from the last 7 days (restorable)"),
          note: z.string().max(1000).nullable().optional().describe("Internal note, admins only"),
        }),
      )
      .output(z.object({ ok: z.literal(true) })),
    setRole: oc
      .route({ method: "PUT", path: "/members/{actorId}/role", summary: "Make a person an admin, a moderator or a member (human admins; not their own role)" })
      .input(z.object({ actorId: s.Uuid, role: z.enum(["admin", "moderator", "member"]) }))
      .output(z.object({ actorId: s.Uuid, role: z.enum(["admin", "moderator", "member"]) })),
    setRestrictions: oc
      .route({ method: "PUT", path: "/members/{actorId}/restrictions", summary: "Flag a member: four independent restrictions (human admins and moderators)" })
      .input(s.MemberRestrictions.partial().extend({ actorId: s.Uuid, note: z.string().max(1000).nullable().optional() }))
      .output(s.MemberRestrictions.extend({ actorId: s.Uuid })),
    warn: oc
      .route({ method: "POST", path: "/members/{actorId}/warn", summary: "Warn a member; they are notified with the note (human admins and moderators)" })
      .input(z.object({ actorId: s.Uuid, note: z.string().min(1).max(1000) }))
      .output(z.object({ ok: z.literal(true) })),
    moderation: oc
      .route({ method: "GET", path: "/members/{actorId}/moderation", summary: "A member's flags, reports and recent content counts (moderators, or agents with moderation.read)" })
      .input(z.object({ actorId: s.Uuid }))
      .output(s.MemberModeration),
  },
  invites: {
    list: oc
      .route({ method: "GET", path: "/invite-links", summary: "Invite links (admins, or agents with invites.read)" })
      .output(z.object({ items: z.array(s.InviteLink) })),
    create: oc
      .route({ method: "POST", path: "/invite-links", summary: "Create an invite link with optional access groups, expiry and use limit" })
      .input(
        z.object({
          label: z.string().max(100).nullable().optional(),
          accessGroupIds: z.array(s.Uuid).max(20).optional(),
          tagIds: z.array(s.Uuid).max(20).optional(),
          expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
          maxUses: z.number().int().min(1).max(100000).nullable().optional(),
        }),
      )
      .output(s.InviteLink),
    revoke: oc
      .route({ method: "POST", path: "/invite-links/{inviteLinkId}/revoke", summary: "Stop a link from working; people who joined keep access" })
      .input(z.object({ inviteLinkId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    accept: oc
      .route({ method: "POST", path: "/invites/accept", summary: "Accept an invite link as the signed-in person (also while pending); another community's link joins it and switches to it" })
      .input(z.object({ token: z.string().min(1).max(100) }))
      .output(z.object({ ok: z.literal(true), gainedSpaceIds: z.array(s.Uuid), communityId: s.Uuid.describe("The link's community, now this session's") })),
    email: oc
      .route({ method: "POST", path: "/invites/email", summary: "Invite people by email (CSV); they join without approval when they sign in" })
      .input(
        z.object({
          invitees: z.array(z.object({ email: z.string().max(320), name: z.string().max(100).nullable().optional() })).min(1).max(500),
          accessGroupIds: z.array(s.Uuid).max(20).optional(),
          tagIds: z.array(s.Uuid).max(20).optional(),
        }),
      )
      .output(
        z.object({
          invited: z.array(z.string()),
          skipped: z.array(z.object({ email: z.string(), reason: z.enum(["invalid", "duplicate", "exists"]) })),
          undelivered: z.array(z.string()),
        }),
      ),
  },
  onboarding: {
    get: oc
      .route({ method: "GET", path: "/me/onboarding", summary: "My Get Started checklist, whether to show the welcome page, and my first-post moment" })
      .output(s.Onboarding),
    update: oc
      .route({ method: "PATCH", path: "/me/onboarding", summary: "Mark the welcome page or first-post moment seen, close the checklist, tick a custom step" })
      .input(
        z.object({
          welcomeSeen: z.literal(true).optional(),
          firstPostSeen: z.literal(true).optional(),
          checklistDismissed: z.boolean().optional(),
          item: z.object({ id: z.string().max(64), done: z.boolean() }).optional(),
        }),
      )
      .output(s.Onboarding),
    welcome: oc
      .route({ method: "GET", path: "/me/welcome", summary: "The first-minute page: three members like me to greet and where to introduce myself" })
      .output(s.Welcome),
    settings: oc
      .route({ method: "GET", path: "/onboarding/settings", summary: "Welcome DM, checklist steps, About text and intro video (admins)" })
      .output(s.OnboardingSettings),
    updateSettings: oc
      .route({ method: "PUT", path: "/onboarding/settings", summary: "Change the welcome DM, checklist steps (null: the defaults), About text and intro video (admins)" })
      .input(
        z.object({
          welcomeDm: s.WelcomeDmSettings.partial().optional(),
          checklistEnabled: z.boolean().optional(),
          checklist: z.array(s.ChecklistItemInput).max(8).nullable().optional(),
          description: z.string().max(5000).nullable().optional().describe("The About text as plain text (clears the rich `about`)"),
          about: s.RichText.nullable().optional().describe("The About text as rich text; `description` becomes its plain text"),
          introVideoUrl: z.url().max(2000).nullable().optional(),
        }),
      )
      .output(s.OnboardingSettings),
  },
  community: {
    about: oc
      .route({ method: "GET", path: "/community/about", summary: "The About page (also public, without signing in, at /api/public/about)" })
      .output(s.CommunityAbout),
    rules: oc
      .route({ method: "GET", path: "/community/rules", summary: "Community rules (members, moderators and agents citing them)" })
      .output(s.CommunityRules),
    updateRules: oc
      .route({ method: "PUT", path: "/community/rules", summary: "Edit the community rules (admins)" })
      .input(z.object({ rules: s.RichText.nullable() }))
      .output(s.CommunityRules),
    settings: oc
      .route({ method: "GET", path: "/community/settings", summary: "Name, logo, brand colour, default language and the top bar's pinned space (admins)" })
      .output(s.CommunitySettings),
    updateSettings: oc
      .route({ method: "PUT", path: "/community/settings", summary: "Change the name, logo, brand colour (contrast-checked), default language, time zone or pinned top bar space (admins)" })
      .input(
        z.object({
          name: z.string().trim().min(1).max(80).optional(),
          logoUrl: s.FileUrl.nullable().optional(),
          brandColor: z
            .string()
            .refine(brandColorReadable, "The brand colour needs at least 4.5:1 contrast as text on the light page and cards (#RRGGBB)")
            .nullable()
            .optional()
            .describe("#RRGGBB; null restores the default blue"),
          defaultLanguage: s.CommunityLanguage.optional(),
          timezone: z.string().min(1).max(64).nullable().optional().describe("IANA time zone, e.g. Asia/Shanghai; null clears it"),
          topBarSpaceId: s.Uuid.nullable().optional(),
        }),
      )
      .output(s.CommunitySettings),
    links: oc
      .route({ method: "GET", path: "/community/links", summary: "Custom sidebar links" })
      .output(z.object({ items: z.array(s.SidebarLink) })),
    createLink: oc
      .route({ method: "POST", path: "/community/links", summary: "Add a sidebar link (admins)" })
      .input(z.object({ label: z.string().trim().min(1).max(60), url: z.string().trim().min(1).max(2000), emoji: z.string().max(16).nullable().optional() }))
      .output(z.object({ items: z.array(s.SidebarLink) })),
    updateLink: oc
      .route({ method: "PATCH", path: "/community/links/{linkId}", summary: "Edit or move a sidebar link (admins)" })
      .input(
        z.object({
          linkId: s.Uuid,
          label: z.string().trim().min(1).max(60).optional(),
          url: z.string().trim().min(1).max(2000).optional(),
          emoji: z.string().max(16).nullable().optional(),
          position: z.number().int().min(0).max(1000).optional(),
        }),
      )
      .output(z.object({ items: z.array(s.SidebarLink) })),
    deleteLink: oc
      .route({ method: "DELETE", path: "/community/links/{linkId}", summary: "Remove a sidebar link (admins)" })
      .input(z.object({ linkId: s.Uuid }))
      .output(z.object({ items: z.array(s.SidebarLink) })),
  },
  join: {
    status: oc
      .route({ method: "GET", path: "/join", summary: "How to join, the questions, and my latest request" })
      .output(s.JoinStatus),
    apply: oc
      .route({ method: "POST", path: "/join", summary: "Submit a join request with answers and sign-up profile fields (pending members)" })
      .input(
        z.object({
          answers: z.array(z.object({ questionId: s.Uuid, answer: z.string().max(2000) })).max(10),
          fields: z.array(s.ProfileFieldInput).max(50).optional(),
        }),
      )
      .output(s.JoinRequest),
    requests: oc
      .route({ method: "GET", path: "/join/requests", summary: "Approval queue (staff, or agents with join.read)" })
      .input(s.Cursor.extend({ status: z.enum(["pending", "approved", "rejected"]).default("pending") }))
      .output(s.page(s.JoinRequestForReview)),
    suggest: oc
      .route({ method: "POST", path: "/join/requests/{requestId}/suggest", summary: "Recommend approve or reject; never decides" })
      .input(z.object({ requestId: s.Uuid, verdict: z.enum(["approve", "reject"]), reason: z.string().min(1).max(1000) }))
      .output(z.object({ ok: z.literal(true) })),
    review: oc
      .route({ method: "POST", path: "/join/requests/{requestId}/review", summary: "Approve or reject (human admins and moderators)" })
      .input(
        z.object({
          requestId: s.Uuid,
          decision: z.enum(["approve", "reject"]),
          note: z.string().max(1000).optional(),
          /** Days before a rejected applicant may apply again; null forbids reapplying. Default 30. */
          reapplyAfterDays: z.number().int().min(0).max(3650).nullable().optional(),
        }),
      )
      .output(z.object({ ok: z.literal(true) })),
    updateSettings: oc
      .route({ method: "PUT", path: "/join/settings", summary: "Join policy and up to 3 questions (admins)" })
      .input(
        z.object({
          policy: s.JoinPolicy,
          questions: z
            .array(
              z.object({
                kind: z.enum(["text", "choice", "email"]),
                prompt: z.string().min(1).max(300),
                options: z.array(z.string().min(1).max(200)).max(10).optional(),
                required: z.boolean().optional(),
              }),
            )
            .max(3),
        }),
      )
      .output(s.JoinStatus),
  },
  feed: {
    home: oc
      .route({ method: "GET", path: "/feed", summary: "Home feed across joined spaces (minus spaces and posts kept out of it)" })
      .input(s.Cursor.extend({ sort: s.PostSort.default("latest"), bookmarked: Flag.optional().describe("Only my bookmarked posts (\"Saved\"), from any space I can read") }))
      .output(s.page(s.Post).extend({ sort: s.PostSort })),
    trending: oc
      .route({ method: "GET", path: "/feed/trending", summary: "Posts pinned to the sidebar's trending list" })
      .input(z.object({ limit: z.coerce.number().int().min(1).max(20).default(5) }))
      .output(z.object({ items: z.array(s.Post) })),
  },
  posts: {
    bookmark: oc
      .route({ method: "PUT", path: "/posts/{postId}/bookmark", summary: "Bookmark a post (private to me)" })
      .input(z.object({ postId: s.Uuid }))
      .output(z.object({ bookmarked: z.boolean() })),
    unbookmark: oc
      .route({ method: "DELETE", path: "/posts/{postId}/bookmark", summary: "Remove a bookmark" })
      .input(z.object({ postId: s.Uuid }))
      .output(z.object({ bookmarked: z.boolean() })),
    follow: oc
      .route({ method: "POST", path: "/posts/{postId}/follow", summary: "Follow a post: hear about every new comment" })
      .input(z.object({ postId: s.Uuid }))
      .output(z.object({ following: z.boolean() })),
    unfollow: oc
      .route({ method: "DELETE", path: "/posts/{postId}/follow", summary: "Stop following a post" })
      .input(z.object({ postId: s.Uuid }))
      .output(z.object({ following: z.boolean() })),
    list: oc
      .route({ method: "GET", path: "/spaces/{spaceId}/posts", summary: "A space's posts, pinned first; drafts and scheduled posts for moderators" })
      .input(
        s.Cursor.extend({
          spaceId: s.Uuid,
          /** Ignored for members when the space does not let them choose. */
          sort: s.PostSort.optional(),
          topicId: s.Uuid.optional(),
          status: z.enum(["draft", "scheduled"]).optional(),
        }),
      )
      .output(s.page(s.Post).extend({ sort: s.PostSort.describe("The sort applied") })),
    get: oc.route({ method: "GET", path: "/posts/{postId}" }).input(z.object({ postId: s.Uuid })).output(s.Post),
    getBySlug: oc
      .route({ method: "GET", path: "/spaces/{spaceId}/posts/by-slug/{slug}", summary: "A post by its slug within a space" })
      .input(z.object({ spaceId: s.Uuid, slug: z.string().min(1).max(200) }))
      .output(s.Post),
    create: oc
      .route({ method: "POST", path: "/spaces/{spaceId}/posts", summary: "Publish a post; admins and moderators may also save a draft or schedule it" })
      .input(
        z.object({
          spaceId: s.Uuid,
          title: z.string().max(300).optional(),
          body: s.RichText,
          coverUrl: s.FileUrl.nullable().optional(),
          topicIds: z.array(s.Uuid).max(5).optional(),
          draft: z.boolean().optional(),
          /** Future time: scheduled (published by the worker). */
          publishAt: s.DateTimeInput.optional(),
          /** A poll in the post: 2–5 options, single choice, optional deadline. */
          poll: s.PollInput.optional(),
          clientKey: s.ClientKey.optional(),
        }),
      )
      .output(s.Post),
    update: oc
      .route({ method: "PATCH", path: "/posts/{postId}", summary: "Edit a post (its author, admins and moderators)" })
      .input(
        z.object({
          postId: s.Uuid,
          title: z.string().max(300).nullable().optional(),
          body: s.RichText.optional(),
          coverUrl: s.FileUrl.nullable().optional(),
          topicIds: z.array(s.Uuid).max(5).optional(),
        }),
      )
      .output(s.Post),
    moderate: oc
      .route({
        method: "PATCH",
        path: "/posts/{postId}/moderation",
        summary: "Slug, backfilled publication time, pins, close or hide comments, hide likes or author, feed (moderators)",
      })
      .input(
        z.object({
          postId: s.Uuid,
          slug: z.string().trim().min(1).max(200).optional(),
          /** Backfill: a past time. Does not bring the post back to the top. */
          publishedAt: s.DateTimeInput.optional(),
          pinned: z.boolean().optional(),
          /** Pinned to the sidebar's trending list. */
          featured: z.boolean().optional(),
          commentsClosed: z.boolean().optional(),
          commentsHidden: z.boolean().optional(),
          likesHidden: z.boolean().optional(),
          authorHidden: z.boolean().optional(),
          excludeFromFeed: z.boolean().optional(),
        }),
      )
      .output(s.Post),
    move: oc
      .route({ method: "POST", path: "/posts/{postId}/move", summary: "Move to another space with comments and reactions (moderators of both)" })
      .input(z.object({ postId: s.Uuid, spaceId: s.Uuid, topicIds: z.array(s.Uuid).max(5).optional() }))
      .output(s.Post),
    changeAuthor: oc
      .route({ method: "PUT", path: "/posts/{postId}/author", summary: "Change the author; they join the space if needed (moderators)" })
      .input(z.object({ postId: s.Uuid, authorId: s.Uuid, notifyAuthor: z.boolean().default(false) }))
      .output(s.Post),
    publish: oc
      .route({ method: "POST", path: "/posts/{postId}/publish", summary: "Publish a draft or scheduled post now, or schedule it (moderators)" })
      .input(z.object({ postId: s.Uuid, at: s.DateTimeInput.optional() }))
      .output(s.Post),
    delete: oc
      .route({ method: "DELETE", path: "/posts/{postId}" })
      .input(z.object({ postId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    suggest: oc
      .route({ method: "POST", path: "/posts/{postId}/suggestions", summary: "Suggest topics or a title (agents, moderators); a person accepts it" })
      .input(
        z.object({
          postId: s.Uuid,
          kind: z.enum(["topics", "title"]),
          topicIds: z.array(s.Uuid).max(5).optional(),
          title: z.string().max(300).optional(),
          reason: z.string().max(1000).optional(),
        }),
      )
      .output(s.PostSuggestion),
    suggestions: oc
      .route({ method: "GET", path: "/post-suggestions", summary: "Suggestions in spaces the viewer moderates, and the viewer's own" })
      .input(s.Cursor.extend({ status: z.enum(["pending", "accepted", "dismissed"]).default("pending"), postId: s.Uuid.optional() }))
      .output(s.page(s.PostSuggestion)),
    reviewSuggestion: oc
      .route({ method: "POST", path: "/post-suggestions/{suggestionId}/review", summary: "Accept (applies it) or dismiss (people who moderate the space)" })
      .input(z.object({ suggestionId: s.Uuid, decision: z.enum(["accept", "dismiss"]) }))
      .output(s.PostSuggestion),
    summary: oc
      .route({
        method: "GET",
        path: "/posts/{postId}/summary",
        summary: "AI summary of the post and its visible comments (only for bodies over 3,000 characters or ≥ 5 comments); extractive without a language model",
      })
      .input(z.object({ postId: s.Uuid }))
      .output(s.PostSummary),
  },
  /** Polls in posts: up to 5 options, single choice, locked once anyone voted, optional deadline. */
  polls: {
    get: oc.route({ method: "GET", path: "/posts/{postId}/poll", summary: "A post's poll as I see it" }).input(z.object({ postId: s.Uuid })).output(s.Poll),
    set: oc
      .route({
        method: "PUT",
        path: "/posts/{postId}/poll",
        summary: "Add, change or remove a post's poll (its author, moderators); options are locked once anyone voted",
      })
      .input(z.object({ postId: s.Uuid, poll: s.PollInput.nullable() }))
      .output(z.object({ poll: s.Poll.nullable() })),
    vote: oc
      .route({ method: "POST", path: "/posts/{postId}/poll/vote", summary: "Vote (people; one choice, final after 15 seconds)" })
      .input(z.object({ postId: s.Uuid, optionId: s.Uuid }))
      .output(s.Poll),
    undoVote: oc
      .route({ method: "DELETE", path: "/posts/{postId}/poll/vote", summary: "Take my vote back, within 15 seconds of casting it" })
      .input(z.object({ postId: s.Uuid }))
      .output(s.Poll),
    voters: oc
      .route({ method: "GET", path: "/posts/{postId}/poll/voters", summary: "Who voted for each option (the creator, admins and moderators)" })
      .input(z.object({ postId: s.Uuid }))
      .output(z.object({ options: z.array(z.object({ id: s.Uuid, label: z.string(), voters: z.array(z.object({ actor: s.ActorSummary, votedAt: z.date() })) })) })),
    export: oc
      .route({ method: "GET", path: "/posts/{postId}/poll/export", summary: "The votes as CSV (UTF-8 with BOM)" })
      .input(z.object({ postId: s.Uuid }))
      .output(z.object({ filename: z.string(), csv: z.string() })),
  },
  /** Global search, recent searches and "Ask" answers, always limited to what the viewer can open. */
  search: {
    query: oc
      .route({
        method: "GET",
        path: "/search",
        summary: "Search posts, comments, chat messages, members, spaces, events and lessons I can see; one type with its filters, or a few of each",
      })
      .input(
        z.object({
          q: z.string().trim().min(1).max(200),
          type: z.enum(["all", ...s.SearchType.options]).default("all"),
          limit: z.coerce.number().int().min(1).max(50).default(20),
          cursor: z.string().regex(/^\d{1,6}$/).optional().describe("A group's nextCursor: the next page of that type"),
          spaceId: s.Uuid.optional().describe("Posts, comments, messages, events: one space"),
          authorId: s.Uuid.optional().describe("Posts, comments: one author"),
          sort: z.enum(["relevance", "latest"]).optional().describe("Posts"),
          kind: z.enum(["human", "agent"]).optional().describe("Members: people or agents"),
          spaceType: z.enum(["posts", "chat", "events", "course", "images", "members"]).optional().describe("Spaces"),
          when: z.enum(["upcoming", "past"]).optional().describe("Events"),
          courseId: s.Uuid.optional().describe("Lessons: one course"),
          semantic: Flag.optional().describe("Also find posts, comments and lessons by meaning"),
          record: Flag.optional().describe("Keep it in my recent searches"),
        }),
      )
      .output(s.SearchResults),
    recent: oc
      .route({ method: "GET", path: "/search/recent", summary: "My last 5 searches" })
      .output(z.object({ items: z.array(z.object({ query: z.string(), searchedAt: z.date() })) })),
    clearRecent: oc.route({ method: "DELETE", path: "/search/recent", summary: "Forget my recent searches" }).output(z.object({ ok: z.literal(true) })),
    ask: oc
      .route({ method: "POST", path: "/ask", summary: "Ask: an answer with citations, only from content I can see" })
      .input(z.object({ q: z.string().trim().min(2).max(500) }))
      .output(s.AskAnswer),
  },
  topics: {
    list: oc
      .route({ method: "GET", path: "/spaces/{spaceId}/topics", summary: "A space's topics" })
      .input(z.object({ spaceId: s.Uuid }))
      .output(z.object({ items: z.array(s.Topic) })),
    create: oc
      .route({ method: "POST", path: "/spaces/{spaceId}/topics", summary: "Add a topic (at most 10 per space; moderators)" })
      .input(z.object({ spaceId: s.Uuid, name: z.string().trim().min(1).max(50), adminOnly: z.boolean().optional(), defaultSort: s.PostSort.nullable().optional() }))
      .output(s.Topic),
    update: oc
      .route({ method: "PATCH", path: "/topics/{topicId}" })
      .input(
        z.object({
          topicId: s.Uuid,
          name: z.string().trim().min(1).max(50).optional(),
          adminOnly: z.boolean().optional(),
          defaultSort: s.PostSort.nullable().optional(),
          position: z.number().int().min(0).max(100).optional(),
        }),
      )
      .output(s.Topic),
    delete: oc
      .route({ method: "DELETE", path: "/topics/{topicId}", summary: "Delete a topic; its posts must be moved to another topic" })
      .input(z.object({ topicId: s.Uuid, moveToTopicId: s.Uuid.optional() }))
      .output(z.object({ ok: z.literal(true), moved: z.number().int() })),
  },
  comments: {
    list: oc
      .route({ method: "GET", path: "/posts/{postId}/comments" })
      .input(s.Cursor.extend({ postId: s.Uuid, sort: s.CommentSort.optional() }))
      .output(s.page(s.Comment).extend({ sort: s.CommentSort })),
    create: oc
      .route({ method: "POST", path: "/posts/{postId}/comments" })
      .input(z.object({ postId: s.Uuid, parentId: s.Uuid.optional(), body: s.RichText, clientKey: s.ClientKey.optional() }))
      .output(s.Comment),
    update: oc
      .route({ method: "PATCH", path: "/comments/{commentId}", summary: "Edit a comment's text (its author); it is marked edited" })
      .input(z.object({ commentId: s.Uuid, body: s.RichText }))
      .output(s.Comment),
    delete: oc
      .route({ method: "DELETE", path: "/comments/{commentId}", summary: "Delete a comment (its author, admins and moderators); one with replies stays as a placeholder" })
      .input(z.object({ commentId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    acceptAnswer: oc
      .route({ method: "PUT", path: "/posts/{postId}/accepted-answer", summary: "Mark a comment as the answer, or clear it (the post's author or a moderator, people)" })
      .input(z.object({ postId: s.Uuid, commentId: s.Uuid.nullable() }))
      .output(z.object({ postId: s.Uuid, acceptedCommentId: s.Uuid.nullable() })),
  },
  /** Migration from other platforms: original authors, times and slugs; no notifications; `*.imported` events. */
  import: {
    post: oc
      .route({ method: "POST", path: "/import/posts", summary: "Import a post as it was (API keys naming import.write)" })
      .input(
        z.object({
          spaceId: s.Uuid,
          authorId: s.Uuid,
          title: z.string().max(300).nullable().optional(),
          body: s.RichText,
          slug: z.string().trim().min(1).max(200).optional(),
          coverUrl: s.FileUrl.nullable().optional(),
          topicIds: z.array(s.Uuid).max(5).optional(),
          createdAt: s.DateTimeInput.optional(),
          publishedAt: s.DateTimeInput.optional(),
          pinned: z.boolean().optional(),
          commentsClosed: z.boolean().optional(),
          /** The post's poll as it was; its deadline may have passed. Votes are not imported. */
          poll: s.PollInput.optional(),
        }),
      )
      .output(s.Post),
    postBody: oc
      .route({ method: "PUT", path: "/import/posts/{postId}/body", summary: "Replace an imported post's body (a converter re-run); nothing else changes and nobody is notified (import.write)" })
      .input(z.object({ postId: s.Uuid, body: s.RichText, poll: s.PollInput.optional() }))
      .output(z.object({ id: s.Uuid })),
    commentBody: oc
      .route({ method: "PUT", path: "/import/comments/{commentId}/body", summary: "Replace an imported comment's body; nothing else changes and nobody is notified (import.write)" })
      .input(z.object({ commentId: s.Uuid, body: s.RichText }))
      .output(z.object({ id: s.Uuid })),
    comment: oc
      .route({ method: "POST", path: "/import/comments", summary: "Import a comment as it was (API keys naming import.write)" })
      .input(z.object({ postId: s.Uuid, parentId: s.Uuid.optional(), authorId: s.Uuid, body: s.RichText, createdAt: s.DateTimeInput.optional() }))
      .output(s.Comment),
    member: oc
      .route({ method: "POST", path: "/import/members", summary: "Import a person as an unclaimed member: profile, role and join date; signing in with the email claims it (import.write)" })
      .input(
        z.object({
          name: z.string().trim().min(1).max(200),
          /** Where the person was imported from, e.g. the importer's name; stored as provenance. */
          source: z.string().trim().min(1).max(60).default("import"),
          email: z.email().max(320).nullable().optional(),
          handle: z.string().max(60).optional(),
          avatarUrl: s.FileUrl.nullable().optional(),
          headline: z.string().max(300).nullable().optional(),
          bio: z.string().max(5000).nullable().optional(),
          role: z.enum(["admin", "moderator", "member"]).optional(),
          status: z.enum(["active", "deactivated", "banned"]).optional(),
          joinedAt: s.DateTimeInput.optional(),
          tagIds: z.array(s.Uuid).max(50).optional(),
          /** The source platform's "visible in the member directory". Null or absent = unknown, which hides them until they claim and choose. */
          showInDirectory: z.boolean().nullable().optional(),
          /** The source platform's member-to-member messaging setting; kept for when they claim (unclaimed members cannot be messaged). */
          allowDms: z.boolean().nullable().optional(),
        }),
      )
      .output(z.object({ id: s.Uuid, handle: z.string(), created: z.boolean() })),
    spaceMembers: oc
      .route({ method: "POST", path: "/import/space-members", summary: "Add imported members to a space with their role and join date, without notifying them (import.write)" })
      .input(
        z.object({
          spaceId: s.Uuid,
          members: z.array(z.object({ actorId: s.Uuid, role: z.enum(["admin", "moderator", "member"]).optional(), joinedAt: s.DateTimeInput.optional() })).max(1000),
        }),
      )
      .output(z.object({ added: z.number().int() })),
    event: oc
      .route({ method: "POST", path: "/import/events", summary: "Import an event as it was: post, times, place and hosts; no invitations (import.write)" })
      .input(
        z.object({
          spaceId: s.Uuid,
          authorId: s.Uuid,
          title: z.string().trim().min(1).max(300),
          body: s.RichText,
          slug: z.string().trim().min(1).max(200).optional(),
          coverUrl: s.FileUrl.nullable().optional(),
          topicIds: z.array(s.Uuid).max(5).optional(),
          createdAt: s.DateTimeInput.optional(),
          publishedAt: s.DateTimeInput.optional(),
          startsAt: s.DateTimeInput,
          endsAt: s.DateTimeInput,
          timezone: z.string().min(1).max(64),
          location: s.EventLocationInput,
          capacity: z.number().int().min(1).max(100000).nullable().optional(),
          hostIds: z.array(s.Uuid).min(1).max(10).optional(),
        }),
      )
      .output(z.object({ id: s.Uuid, slug: z.string(), startsAt: z.date(), endsAt: z.date() })),
    course: oc
      .route({ method: "POST", path: "/import/courses", summary: "Import a course (its space; slug kept when free); nobody is enrolled (import.write)" })
      .input(
        z.object({
          name: z.string().trim().min(1).max(100),
          description: z.string().max(2000).nullable().optional(),
          emoji: z.string().max(16).nullable().optional(),
          visibility: s.SpaceVisibility.default("open"),
          groupId: s.Uuid.nullable().optional(),
          slug: z.string().trim().min(1).max(100).optional(),
        }),
      )
      .output(z.object({ id: s.Uuid, slug: z.string() })),
    courseSection: oc
      .route({ method: "POST", path: "/import/courses/{courseId}/sections", summary: "Import a course section at the end, with its original time (import.write)" })
      .input(z.object({ courseId: s.Uuid, title: z.string().trim().min(1).max(200), createdAt: s.DateTimeInput.optional() }))
      .output(z.object({ id: s.Uuid, courseId: s.Uuid, title: z.string(), position: z.number().int() }).passthrough()),
    lesson: oc
      .route({ method: "POST", path: "/import/sections/{sectionId}/lessons", summary: "Import a lesson as it was: blocks, draft or published, original times; nobody is told (import.write)" })
      .input(
        z.object({
          sectionId: s.Uuid,
          title: z.string().trim().min(1).max(300),
          blocks: z.array(s.LessonBlockInput).max(200),
          status: z.enum(["draft", "published"]),
          createdAt: s.DateTimeInput.optional(),
          publishedAt: s.DateTimeInput.nullable().optional(),
        }),
      )
      .output(z.object({ id: s.Uuid })),
    rsvps: oc
      .route({ method: "POST", path: "/import/events/{eventId}/rsvps", summary: "Import RSVPs as they were; nobody is notified (import.write)" })
      .input(
        z.object({
          eventId: s.Uuid,
          rsvps: z.array(z.object({ actorId: s.Uuid, status: s.EventRsvpStatus, respondedAt: s.DateTimeInput.optional() })).max(5000),
        }),
      )
      .output(z.object({ imported: z.number().int() })),
  },
  reactions: {
    settings: oc
      .route({ method: "GET", path: "/reactions/settings", summary: "The reaction set for posts and comments, and which ones are on" })
      .output(s.ReactionSettings),
    updateSettings: oc
      .route({ method: "PUT", path: "/reactions/settings", summary: "Turn post and comment reactions on or off (admins; at least one stays on)" })
      .input(z.object({ enabled: z.array(s.ReactionKey).min(1) }))
      .output(s.ReactionSettings),
    breakdown: oc
      .route({ method: "GET", path: "/reactions/breakdown", summary: "Counts per reaction on a post or comment; admins and moderators also see who reacted" })
      .input(z.object({ subjectType: z.enum(["post", "comment"]), subjectId: s.Uuid }))
      .output(s.ReactionBreakdown),
    toggle: oc
      .route({ method: "POST", path: "/reactions", summary: "Toggle a reaction: posts and comments take the community's reaction set, messages any emoji" })
      .input(
        z.object({
          subjectType: z.enum(["post", "comment", "message"]),
          subjectId: s.Uuid,
          emoji: z.string().min(1).max(32).default("👍"),
        }),
      )
      .output(z.object({ reacted: z.boolean() })),
  },
  /** Chat spaces, DMs (with members or agents) and group DMs. */
  chat: {
    conversations: oc
      .route({ method: "GET", path: "/conversations", summary: "My DMs, group DMs and chat spaces with unread counts, most recent first" })
      .input(z.object({ filter: z.enum(["all", "unread", "agents"]).default("all") }))
      .output(z.object({ items: z.array(s.Conversation), unreadTotal: z.number().int() })),
    get: oc
      .route({ method: "GET", path: "/conversations/{roomId}" })
      .input(z.object({ roomId: s.Uuid }))
      .output(s.Conversation),
    spaceRoom: oc
      .route({ method: "GET", path: "/spaces/{spaceId}/chat", summary: "The conversation of a chat space" })
      .input(z.object({ spaceId: s.Uuid }))
      .output(s.Conversation),
    people: oc
      .route({ method: "GET", path: "/chat/people", summary: "Members and agents to start a conversation with" })
      .input(z.object({ q: z.string().max(100).optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }))
      .output(z.object({ items: z.array(s.ChatRecipient) })),
    openDm: oc
      .route({ method: "POST", path: "/conversations/dm", summary: "Open (or start) the 1:1 conversation with a member or an agent" })
      .input(z.object({ actorId: s.Uuid }))
      .output(s.Conversation),
    createGroup: oc
      .route({ method: "POST", path: "/conversations/group", summary: "Start a group DM (up to 10 people; no agents)" })
      .input(z.object({ actorIds: z.array(s.Uuid).min(2).max(9), title: z.string().max(100).nullable().optional() }))
      .output(s.Conversation),
    leave: oc
      .route({ method: "POST", path: "/conversations/{roomId}/leave", summary: "Leave a group DM" })
      .input(z.object({ roomId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    mute: oc
      .route({ method: "POST", path: "/conversations/{roomId}/mute", summary: "Mute my DM or group DM (mentions still notify)" })
      .input(z.object({ roomId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    unmute: oc
      .route({ method: "POST", path: "/conversations/{roomId}/unmute", summary: "Unmute my DM or group DM" })
      .input(z.object({ roomId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    messages: oc
      .route({ method: "GET", path: "/conversations/{roomId}/messages", summary: "Top-level messages, newest first" })
      .input(s.Cursor.extend({ roomId: s.Uuid }))
      .output(s.page(s.ChatMessage)),
    send: oc
      .route({ method: "POST", path: "/conversations/{roomId}/messages", summary: "Send a message, or a thread reply with parentId" })
      .input(z.object({ roomId: s.Uuid, parentId: s.Uuid.optional(), body: s.RichText, clientKey: s.ClientKey.optional() }))
      .output(s.ChatMessage),
    thread: oc
      .route({ method: "GET", path: "/messages/{messageId}/thread", summary: "A message's thread: the message and its replies, oldest first" })
      .input(s.Cursor.extend({ messageId: s.Uuid }))
      .output(s.page(s.ChatMessage).extend({ root: s.ChatMessage, following: z.boolean().describe("I follow this thread (it is in my thread inbox)") })),
    threads: oc
      .route({
        method: "GET",
        path: "/chat/threads",
        summary: "My thread inbox: threads I started, replied in, was mentioned in or followed, across all conversations I can read, latest reply first",
      })
      .input(
        z.object({
          filter: z.enum(["all", "unread"]).default("all"),
          cursor: s.Uuid.optional().describe("lastReply.id of the last thread on the previous page"),
          limit: z.coerce.number().int().min(1).max(50).default(20),
        }),
      )
      .output(z.object({ items: z.array(s.ChatThread), nextCursor: s.Uuid.nullable(), unreadThreads: z.number().int().describe("Threads with unread replies") })),
    unreadThreads: oc
      .route({ method: "GET", path: "/chat/threads/unread", summary: "How many followed threads have unread replies" })
      .output(z.object({ unreadThreads: z.number().int() })),
    followThread: oc
      .route({ method: "PUT", path: "/messages/{messageId}/follow", summary: "Follow or unfollow a thread (my thread inbox and reply notifications)" })
      .input(z.object({ messageId: s.Uuid, following: z.boolean() }))
      .output(z.object({ following: z.boolean() })),
    markThreadRead: oc
      .route({ method: "POST", path: "/messages/{messageId}/thread/read", summary: "Mark a thread I follow read up to its latest reply" })
      .input(z.object({ messageId: s.Uuid }))
      .output(z.object({ ok: z.literal(true), previous: s.Uuid.nullable() })),
    edit: oc
      .route({ method: "PATCH", path: "/messages/{messageId}", summary: "Edit my message" })
      .input(z.object({ messageId: s.Uuid, body: s.RichText }))
      .output(s.ChatMessage),
    delete: oc
      .route({ method: "DELETE", path: "/messages/{messageId}", summary: "Delete my message (moderators: any in their chat spaces)" })
      .input(z.object({ messageId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    pin: oc
      .route({ method: "PUT", path: "/messages/{messageId}/pin", summary: "Pin or unpin (chat spaces: admins and moderators; DMs: participants)" })
      .input(z.object({ messageId: s.Uuid, pinned: z.boolean() }))
      .output(s.ChatMessage),
    pins: oc
      .route({ method: "GET", path: "/conversations/{roomId}/pins", summary: "Pinned messages" })
      .input(z.object({ roomId: s.Uuid }))
      .output(z.object({ items: z.array(s.ChatMessage) })),
    markRead: oc
      .route({ method: "POST", path: "/conversations/{roomId}/read", summary: "Mark read up to a message (default: all)" })
      .input(z.object({ roomId: s.Uuid, messageId: s.Uuid.optional() }))
      .output(z.object({ ok: z.literal(true), previous: s.Uuid.nullable() })),
    markUnread: oc
      .route({ method: "POST", path: "/conversations/{roomId}/unread", summary: "Mark a message and everything after it unread" })
      .input(z.object({ roomId: s.Uuid, messageId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    typing: oc
      .route({ method: "POST", path: "/conversations/{roomId}/typing", summary: "Tell the others I am typing" })
      .input(z.object({ roomId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    blocks: oc
      .route({ method: "GET", path: "/chat/blocks", summary: "People I blocked" })
      .output(z.object({ items: z.array(z.object({ actor: s.ActorSummary, createdAt: z.date() })) })),
    block: oc
      .route({ method: "POST", path: "/chat/blocks", summary: "Block a member or agent (not admins or moderators; they are not told): no 1:1 DMs either way, and their posts, comments, chat messages and notifications are hidden from me" })
      .input(z.object({ actorId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    unblock: oc
      .route({ method: "DELETE", path: "/chat/blocks/{actorId}" })
      .input(z.object({ actorId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    settings: oc.route({ method: "GET", path: "/chat/settings", summary: "My DM settings and the community's DM rules" }).output(s.DmSettings),
    updateSettings: oc
      .route({ method: "PUT", path: "/chat/settings", summary: "Turn my DMs off or on; whether agents may message me first" })
      .input(z.object({ allowDms: z.boolean().optional(), allowAgentDms: z.boolean().optional() }))
      .output(s.DmSettings),
    updateCommunitySettings: oc
      .route({ method: "PUT", path: "/chat/community-settings", summary: "DMs on or off community-wide; days before new members can DM (admins)" })
      .input(
        z.object({
          dmsEnabled: z.boolean().optional(),
          dmMinDaysSinceJoin: z.number().int().min(0).max(365).optional(),
          dmMinLevel: z.number().int().min(1).max(9).optional().describe("Members below this level cannot start DMs with members (1: no gate)"),
        }),
      )
      .output(z.object({ dmsEnabled: z.boolean(), dmMinDaysSinceJoin: z.number().int(), dmMinLevel: z.number().int() })),
    setMemberDms: oc
      .route({ method: "PUT", path: "/members/{actorId}/dms", summary: "Turn DMs off (or on) for one member (admins)" })
      .input(z.object({ actorId: s.Uuid, disabled: z.boolean() }))
      .output(z.object({ ok: z.literal(true), disabled: z.boolean() })),
    events: oc
      .route({ method: "GET", path: "/chat/events", summary: "Live chat updates (server-sent events)", tags: ["realtime"] })
      .output(eventIterator(s.ChatEvent)),
  },
  /**
   * An event's live video room: the host and the guests on stage send video, viewers watch. Peer-to-peer (at most 6, one
   * guest) unless the deployment has a LiveKit server (`transport: "livekit"`, larger rooms and stage).
   */
  live: {
    get: oc
      .route({ method: "GET", path: "/events/{eventId}/live", summary: "An event's live room: state, who is in, and my place in it" })
      .input(z.object({ eventId: s.Uuid }))
      .output(s.LiveRoom),
    start: oc
      .route({ method: "POST", path: "/events/{eventId}/live/start", summary: "Go live (event hosts, admins and moderators; starting twice is fine)" })
      .input(z.object({ eventId: s.Uuid }))
      .output(s.LiveRoom),
    end: oc
      .route({ method: "POST", path: "/events/{eventId}/live/end", summary: "End the live room for everyone (ending twice is fine)" })
      .input(z.object({ eventId: s.Uuid }))
      .output(s.LiveRoom),
    join: oc
      .route({ method: "POST", path: "/live/{roomId}/join", summary: "Enter a live room (the host as host, others as viewers); joining again replaces my earlier connection" })
      .input(z.object({ roomId: s.Uuid }))
      .output(s.LiveRoom),
    leave: oc
      .route({ method: "POST", path: "/live/{roomId}/leave", summary: "Leave a live room" })
      .input(z.object({ roomId: s.Uuid }))
      .output(s.LiveRoom),
    heartbeat: oc
      .route({ method: "POST", path: "/live/{roomId}/heartbeat", summary: "Stay in the room (every ~10 s; participants unseen for 30 s drop out) and get it as it is now" })
      .input(z.object({ roomId: s.Uuid }))
      .output(s.LiveRoom),
    setRole: oc
      .route({ method: "PUT", path: "/live/{roomId}/participants/{actorId}/role", summary: "Invite someone in the room on stage (guest, at most one) or back to the audience (host only)" })
      .input(z.object({ roomId: s.Uuid, actorId: s.Uuid, role: z.enum(["guest", "viewer"]) }))
      .output(s.LiveRoom),
    remove: oc
      .route({ method: "DELETE", path: "/live/{roomId}/participants/{actorId}", summary: "Remove someone from the room; they cannot rejoin until allowed (host only)" })
      .input(z.object({ roomId: s.Uuid, actorId: s.Uuid }))
      .output(s.LiveRoom),
    allow: oc
      .route({ method: "POST", path: "/live/{roomId}/participants/{actorId}/allow", summary: "Let a removed member back in (host only)" })
      .input(z.object({ roomId: s.Uuid, actorId: s.Uuid }))
      .output(s.LiveRoom),
    signal: oc
      .route({ method: "POST", path: "/live/{roomId}/signals", summary: "Send a WebRTC offer, answer or ICE candidate to another participant of a peer-to-peer room" })
      .input(z.object({ roomId: s.Uuid, to: s.Uuid.describe("The recipient's participant id"), payload: s.LiveSignalPayload }))
      .output(z.object({ id: s.Uuid })),
    token: oc
      .route({ method: "POST", path: "/live/{roomId}/token", summary: "Connect my place in the room to its media: a LiveKit token whose grants follow my role (viewers subscribe only), or ICE servers for a peer-to-peer room. Participants only" })
      .input(z.object({ roomId: s.Uuid }))
      .output(s.LiveConnection),
    signals: oc
      .route({ method: "GET", path: "/live/{roomId}/signals", summary: "Signals waiting for my connection to the room, oldest first (after `after`, plus the last few seconds)" })
      .input(z.object({ roomId: s.Uuid, after: s.Uuid.optional() }))
      .output(z.object({ participantId: s.Uuid, items: z.array(z.object({ id: s.Uuid, from: s.Uuid, payload: s.LiveSignalPayload })) })),
    events: oc
      .route({ method: "GET", path: "/live/{roomId}/events", summary: "Roster changes and signals waiting for me (server-sent events)", tags: ["realtime"] })
      .input(z.object({ roomId: s.Uuid }))
      .output(eventIterator(s.LiveEvent)),
  },
  /** The report queue: members flag messages, posts, comments and members; admins and moderators review. */
  reports: {
    create: oc
      .route({ method: "POST", path: "/reports", summary: "Report a message (DM or chat), post, comment or member" })
      .input(
        z.object({
          subjectType: s.ReportSubject,
          subjectId: s.Uuid,
          reason: s.ReportReason,
          note: z.string().max(1000).nullable().optional(),
        }),
      )
      .output(s.Report),
    list: oc
      .route({ method: "GET", path: "/reports", summary: "Reports, newest first (admins and moderators, or agents with reports.read)" })
      .input(s.Cursor.extend({ status: s.ReportStatus.default("open"), subjectType: s.ReportSubject.optional() }))
      .output(s.page(s.Report)),
    review: oc
      .route({ method: "POST", path: "/reports/{reportId}/review", summary: "Resolve or dismiss a report (admins and moderators)" })
      .input(
        z.object({
          reportId: s.Uuid,
          decision: z.enum(["resolve", "dismiss"]),
          note: z.string().max(1000).nullable().optional(),
          action: s.ModerationAction.nullable().optional().describe("With resolve: hide the content, warn, flag or ban (admins) its author"),
          deleteRecentContent: z.boolean().optional().describe("With ban: also hide their last 7 days of content"),
        }),
      )
      .output(s.Report),
  },
  /**
   * Moderation: held posts and comments, reports and agent suggestions in one inbox; the decision log with
   * undo and restore; first-post review and the word filter. People decide; agents read and suggest.
   */
  moderation: {
    inbox: oc
      .route({ method: "GET", path: "/moderation/inbox", summary: "Held content, reports and agent suggestions, newest first (moderators, or agents with moderation.read)" })
      .input(s.Cursor.extend({ tab: s.ReviewStatus.default("pending") }))
      .output(s.page(s.InboxItem)),
    counts: oc
      .route({ method: "GET", path: "/moderation/counts", summary: "Items waiting in the inbox" })
      .output(z.object({ reviews: z.number().int(), reports: z.number().int() })),
    decide: oc
      .route({ method: "POST", path: "/moderation/reviews/{reviewId}/decide", summary: "Approve (publish) or reject held content, with a note for the author (human moderators)" })
      .input(z.object({ reviewId: s.Uuid, decision: z.enum(["approve", "reject"]), note: z.string().max(1000).nullable().optional() }))
      .output(s.ContentReview),
    remove: oc
      .route({ method: "POST", path: "/moderation/remove", summary: "Hide a post, comment or message (restorable from the log; human moderators)" })
      .input(z.object({ subjectType: z.enum(["post", "comment", "message"]), subjectId: s.Uuid, note: z.string().max(1000).nullable().optional() }))
      .output(s.ModerationLogEntry),
    log: oc
      .route({ method: "GET", path: "/moderation/log", summary: "Every moderation decision, newest first; optionally about one member" })
      .input(s.Cursor.extend({ actorId: s.Uuid.optional() }))
      .output(s.page(s.ModerationLogEntry)),
    undo: oc
      .route({ method: "POST", path: "/moderation/log/{entryId}/undo", summary: "Take a decision back (reviews, reports, hidden content, bans, flags)" })
      .input(z.object({ entryId: s.Uuid }))
      .output(s.ModerationLogEntry),
    restore: oc
      .route({ method: "POST", path: "/moderation/log/{entryId}/restore", summary: "Bring back content a decision hid, keeping the decision" })
      .input(z.object({ entryId: s.Uuid }))
      .output(s.ModerationLogEntry),
    settings: oc.route({ method: "GET", path: "/moderation/settings", summary: "First-post review and the word filter" }).output(s.ModerationSettings),
    updateSettings: oc
      .route({ method: "PUT", path: "/moderation/settings", summary: "Turn first-post review on or off; set the blocked words (admins)" })
      .input(z.object({ firstPostReview: z.boolean().optional(), blockedWords: z.array(z.string().max(100)).max(500).optional() }))
      .output(s.ModerationSettings),
    riskyMembers: oc
      .route({ method: "GET", path: "/moderation/risky-members", summary: "Members with risk signals (reports, rejected or filtered content, new-member bursts), riskiest first" })
      .input(z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }))
      .output(z.object({ items: z.array(s.RiskyMember) })),
    suggest: oc
      .route({ method: "POST", path: "/moderation/suggestions", summary: "Agents: suggest hiding content or warning, flagging or banning members; each becomes an approval card" })
      .input(
        z.object({
          items: z
            .array(
              z.object({
                subjectType: s.ReportSubject,
                subjectId: s.Uuid,
                action: s.ModerationAction,
                risk: s.RiskLevel,
                reason: z.string().min(1).max(1000),
                category: s.ReportReason.optional(),
              }),
            )
            .min(1)
            .max(50),
        }),
      )
      .output(z.object({ items: z.array(s.Report) })),
  },
  events: {
    list: oc
      .route({ method: "GET", path: "/events", summary: "Events in spaces I can read: upcoming, past, mine (going or waitlisted), hosting, or every event overlapping a range (calendar)" })
      .input(
        z.object({
          spaceId: s.Uuid.optional(),
          filter: z.enum(["upcoming", "past", "going", "hosting", "all"]).optional(),
          from: s.DateTimeInput.optional(),
          to: s.DateTimeInput.optional(),
          topicId: s.Uuid.optional(),
          limit: z.coerce.number().int().min(1).max(500).default(50),
        }),
      )
      .output(z.object({ items: z.array(s.EventSummary) })),
    get: oc
      .route({ method: "GET", path: "/events/{eventId}", summary: "An event with my RSVP, whether I may RSVP (and why not), attendees, calendar link; reminders for hosts" })
      .input(z.object({ eventId: s.Uuid }))
      .output(s.EventDetail),
    create: oc
      .route({
        method: "POST",
        path: "/events",
        summary: "Create an event (a post in an event space plus its time, place, hosts, capacity, RSVP rules and reminders), or a recurring series; invitations go out when it is published",
      })
      .input(
        EventFields.extend({
          spaceId: s.Uuid,
          title: z.string().trim().min(1).max(255),
          body: s.RichText,
          coverUrl: s.FileUrl.nullable().optional(),
          topicIds: z.array(s.Uuid).max(5).optional(),
          draft: z.boolean().optional(),
          publishAt: s.DateTimeInput.optional(),
          recurrence: s.RecurrenceRule.nullable().optional(),
          inviteeIds: z.array(s.Uuid).max(500).optional(),
          defaultReminder: z.boolean().default(true).describe("The reminder 24 hours before, to people going"),
          reminders: z.array(s.EventReminderInput).max(20).optional(),
        }),
      )
      .output(s.EventDetail),
    update: oc
      .route({ method: "PATCH", path: "/events/{eventId}", summary: "Edit this occurrence or this and the following ones; moving the time or place notifies people going or waiting" })
      .input(
        EventFields.partial().extend({
          eventId: s.Uuid,
          scope: z.enum(["this", "following"]).default("this"),
          title: z.string().trim().min(1).max(255).optional(),
          body: s.RichText.optional(),
          coverUrl: s.FileUrl.nullable().optional(),
          topicIds: z.array(s.Uuid).max(5).optional(),
          recurrence: s.RecurrenceRule.nullable().optional().describe("With scope following: replaces the later occurrences"),
          recordingUrl: z.url().max(2000).nullable().optional().describe("The recording, for after the event (this occurrence only): the card's \"Join\" becomes \"Watch recording\""),
        }),
      )
      .output(s.EventDetail),
    delete: oc
      .route({ method: "DELETE", path: "/events/{eventId}", summary: "Cancel this occurrence, or this and the following ones (attendees are told)" })
      .input(z.object({ eventId: s.Uuid, scope: z.enum(["this", "following"]).default("this") }))
      .output(z.object({ ok: z.literal(true), deleted: z.number().int() })),
    rsvp: oc
      .route({ method: "POST", path: "/events/{eventId}/rsvp", summary: "RSVP going or not going; a full event puts me on the waitlist" })
      .input(z.object({ eventId: s.Uuid, status: z.enum(["going", "not_going"]) }))
      // Null: the event is closed to the viewer (they blocked its author) and only their answer was taken.
      .output(z.object({ status: s.EventRsvpStatus, event: s.EventDetail.nullable() })),
    attendees: oc
      .route({ method: "GET", path: "/events/{eventId}/attendees", summary: "Who is going, waiting or not going (and public guests)" })
      .input(z.object({ eventId: s.Uuid, status: s.EventRsvpStatus.optional() }))
      .output(s.EventAttendees),
    invite: oc
      .route({ method: "POST", path: "/events/{eventId}/invitations", summary: "Invite members by hand (hosts and moderators); sent now, or when the event is published" })
      .input(z.object({ eventId: s.Uuid, actorIds: z.array(s.Uuid).min(1).max(500) }))
      .output(z.object({ invited: z.number().int() })),
    ics: oc
      .route({ method: "GET", path: "/events/{eventId}/ics", summary: "The event as an iCalendar (.ics) file" })
      .input(z.object({ eventId: s.Uuid }))
      .output(z.object({ filename: z.string(), content: z.string() })),
    reminders: oc
      .route({ method: "GET", path: "/events/{eventId}/reminders", summary: "An event's reminders and recaps (hosts, moderators, agents with events.reminders)" })
      .input(z.object({ eventId: s.Uuid }))
      .output(z.object({ items: z.array(s.EventReminder) })),
    createReminder: oc
      .route({ method: "POST", path: "/events/{eventId}/reminders", summary: "Add a reminder or recap; one added by an agent is sent as that agent (\"Sent by X\")" })
      .input(s.EventReminderInput.extend({ eventId: s.Uuid }))
      .output(z.object({ items: z.array(s.EventReminder) })),
    updateReminder: oc
      .route({ method: "PATCH", path: "/events/reminders/{reminderId}", summary: "Edit a reminder (subject, body, time, audience, sender)" })
      .input(
        z.object({
          reminderId: s.Uuid,
          subject: z.string().trim().min(1).max(200).optional(),
          body: z.string().trim().min(1).max(5000).optional(),
          anchor: z.enum(["start", "end"]).optional(),
          offsetMinutes: z.number().int().min(-86400).max(86400).optional(),
          audience: s.EventReminderAudience.optional(),
          senderId: s.Uuid.nullable().optional(),
        }),
      )
      .output(z.object({ items: z.array(s.EventReminder) })),
    deleteReminder: oc
      .route({ method: "DELETE", path: "/events/reminders/{reminderId}", summary: "Delete a reminder (the default one too)" })
      .input(z.object({ reminderId: s.Uuid }))
      .output(z.object({ items: z.array(s.EventReminder) })),
    calendarFeeds: oc
      .route({ method: "GET", path: "/events/calendar-feeds", summary: "My iCalendar subscription URLs: my events, and each event space I can read" })
      .output(s.CalendarFeeds),
    resetCalendarFeeds: oc
      .route({ method: "POST", path: "/events/calendar-feeds/reset", summary: "New secret calendar URLs; old subscriptions stop working" })
      .output(s.CalendarFeeds),
  },
  /**
   * The community's agents (#17). Managing them (profiles, keys, the space × action matrix, approval rules, quotas,
   * webhooks, the operation log, analytics, workflows) is for human admins. Agents read their own wake-ups.
   */
  agents: {
    list: oc
      .route({ method: "GET", path: "/agents", summary: "The community's agents with owner, scopes and actions this week (human admins)" })
      .output(z.object({ items: z.array(s.AgentListItem), pendingApprovals: z.number().int(), connection: s.AgentConnection })),
    get: oc
      .route({ method: "GET", path: "/agents/{agentId}", summary: "An agent's profile, rules, keys, webhooks and how to connect it (human admins)" })
      .input(z.object({ agentId: s.Uuid }))
      .output(s.AgentDetail),
    create: oc
      .route({ method: "POST", path: "/agents", summary: "Create an agent (human admins)" })
      .input(
        s.AgentProfileInput.extend({
          handle: z.string().trim().min(2).max(40).regex(/^[a-z0-9_-]+$/),
          displayName: z.string().trim().min(1).max(100),
          skipIfAnswered: s.AgentSkipRule.optional(),
        }),
      )
      .output(s.AgentDetail),
    update: oc
      .route({ method: "PATCH", path: "/agents/{agentId}", summary: "Edit an agent's profile, owner, prompt and suggested questions, or pause it (human admins)" })
      .input(s.AgentProfileInput.extend({ agentId: s.Uuid, status: z.enum(["active", "deactivated"]).optional() }))
      .output(s.AgentDetail),
    updatePolicy: oc
      .route({ method: "PUT", path: "/agents/{agentId}/policy", summary: "Space × action matrix, approval rules, daily quota, skip-if-answered and event subscriptions (human admins)" })
      .input(
        z.object({
          agentId: s.Uuid,
          spacePermissions: s.AgentSpacePermissions.nullable().optional().describe("Null: the API keys' scopes alone"),
          approvalActions: z.array(s.ApprovalAction).optional(),
          dailyQuota: z.number().int().min(1).max(100000).nullable().optional(),
          skipIfAnswered: s.AgentSkipRule.optional(),
          subscribedEvents: z.array(s.BroadcastWakeup).optional(),
          subscribedSpaceIds: z.array(s.Uuid).max(500).optional(),
        }),
      )
      .output(s.AgentDetail),
    issueKey: oc
      .route({ method: "POST", path: "/agents/{agentId}/keys", summary: "Issue a scoped API key; the secret is shown once (human admins)" })
      .input(z.object({ agentId: s.Uuid, name: z.string().trim().min(1).max(100), actions: z.array(z.string().max(100)).min(1).max(100), spaceIds: z.array(s.Uuid).max(500).optional(), expiresAt: s.DateTimeInput.optional() }))
      .output(s.ApiKeyInfo.pick({ id: true, name: true, prefix: true, scopes: true, expiresAt: true }).extend({ secret: z.string() })),
    revokeKey: oc
      .route({ method: "DELETE", path: "/agents/{agentId}/keys/{keyId}", summary: "Revoke an API key (human admins)" })
      .input(z.object({ agentId: s.Uuid, keyId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    log: oc
      .route({ method: "GET", path: "/agents/{agentId}/log", summary: "The agent's operation log from the audit log, newest first (human admins)" })
      .input(s.Cursor.extend({ agentId: s.Uuid }))
      .output(s.page(s.AgentLogEntry)),
    analytics: oc
      .route({ method: "GET", path: "/agents/analytics", summary: "Answers, helpful rate, hand-off rate, writes and estimated time saved per agent (human admins)" })
      .input(z.object({ days: z.coerce.number().int().min(1).max(365).default(30), agentId: s.Uuid.optional() }))
      .output(s.AgentAnalytics),
    createWebhook: oc
      .route({ method: "POST", path: "/agents/{agentId}/webhooks", summary: "Add a webhook that wakes the agent; the signing secret is shown once (human admins)" })
      .input(z.object({ agentId: s.Uuid, url: z.url().max(2000), events: z.array(s.WakeupType).max(10).default([]) }))
      .output(s.AgentWebhook.extend({ secret: z.string() })),
    updateWebhook: oc
      .route({ method: "PATCH", path: "/agents/{agentId}/webhooks/{webhookId}", summary: "Change a webhook's URL or events, turn it off, or rotate its secret (human admins)" })
      .input(z.object({ agentId: s.Uuid, webhookId: s.Uuid, url: z.url().max(2000).optional(), events: z.array(s.WakeupType).max(10).optional(), active: z.boolean().optional(), rotateSecret: z.boolean().optional() }))
      .output(s.AgentWebhook.extend({ secret: z.string().nullable() })),
    deleteWebhook: oc
      .route({ method: "DELETE", path: "/agents/{agentId}/webhooks/{webhookId}", summary: "Remove a webhook (human admins)" })
      .input(z.object({ agentId: s.Uuid, webhookId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    deliveries: oc
      .route({ method: "GET", path: "/agents/{agentId}/webhooks/{webhookId}/deliveries", summary: "A webhook's delivery log: attempts, response status, errors (human admins)" })
      .input(s.Cursor.extend({ agentId: s.Uuid, webhookId: s.Uuid }))
      .output(s.page(s.WebhookDelivery)),
    pingWebhook: oc
      .route({ method: "POST", path: "/agents/{agentId}/webhooks/{webhookId}/ping", summary: "Send a test wake-up (human admins)" })
      .input(z.object({ agentId: s.Uuid, webhookId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    dmRequests: oc
      .route({ method: "GET", path: "/agents/dm-requests", summary: "Approval cards for agent DMs (human admins and moderators)" })
      .input(s.Cursor.extend({ status: z.enum(["pending", "sent", "dismissed"]).default("pending") }))
      .output(s.page(s.AgentDmRequest)),
    decideDmRequest: oc
      .route({ method: "POST", path: "/agents/dm-requests/{requestId}/decide", summary: "Send an agent DM (as written or edited) or dismiss it (human admins and moderators)" })
      .input(z.object({ requestId: s.Uuid, decision: z.enum(["send", "dismiss"]), text: z.string().max(5000).optional() }))
      .output(s.AgentDmRequest),
    requestDm: oc
      .route({ method: "POST", path: "/agents/me/dm-requests", summary: "Agents: ask a person to approve a DM to members (needed under the chat.dm approval rule, or for several members)" })
      .input(z.object({ recipientIds: z.array(s.Uuid).min(1).max(500), text: z.string().min(1).max(5000), reason: z.string().max(500).optional() }))
      .output(s.AgentDmRequest),
    wakeups: oc
      .route({ method: "GET", path: "/agents/me/wakeups", summary: "Agents: my wake-ups after a cursor (or the latest), for polling" })
      .input(z.object({ after: s.Uuid.optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }))
      .output(z.object({ items: z.array(s.Wakeup), cursor: s.Uuid.nullable() })),
    events: oc
      .route({ method: "GET", path: "/agents/me/events", summary: "Agents: my wake-ups as server-sent events (from `after`, or from now)", tags: ["realtime"] })
      .input(z.object({ after: s.Uuid.optional() }))
      .output(eventIterator(s.Wakeup)),
  },
  /** "Ask": members' conversations with the community agent, hand-off to a person, and the AI inbox. */
  assistant: {
    get: oc.route({ method: "GET", path: "/assistant", summary: "The community agent behind Ask: bio, suggested questions, owner" }).output(s.Assistant),
    conversations: oc
      .route({ method: "GET", path: "/assistant/conversations", summary: "My conversations with the community agent, newest first" })
      .input(s.Cursor)
      .output(s.page(s.AssistantConversation)),
    conversation: oc
      .route({ method: "GET", path: "/assistant/conversations/{conversationId}", summary: "One conversation (its member, or admins, moderators and the agent's owner)" })
      .input(z.object({ conversationId: s.Uuid }))
      .output(s.AssistantConversation),
    start: oc
      .route({ method: "POST", path: "/assistant/conversations", summary: "New conversation: ask the community agent; it answers from what you can see, citing sources" })
      .input(z.object({ question: z.string().trim().min(1).max(2000) }))
      .output(s.AssistantConversation),
    send: oc
      .route({ method: "POST", path: "/assistant/conversations/{conversationId}/messages", summary: "Write in a conversation: the member, the person who took it over, or the agent while it answers" })
      .input(z.object({ conversationId: s.Uuid, text: z.string().trim().min(1).max(5000) }))
      .output(s.AssistantConversation),
    rate: oc
      .route({ method: "PUT", path: "/assistant/messages/{messageId}/rating", summary: "👍 / 👎 an agent answer (null: take it back)" })
      .input(z.object({ messageId: s.Uuid, helpful: z.boolean().nullable() }))
      .output(z.object({ messageId: s.Uuid, helpful: z.boolean().nullable() })),
    handOff: oc
      .route({ method: "POST", path: "/assistant/conversations/{conversationId}/handoff", summary: "Not helpful → hand off to the owner: the agent stops and its owner hears about it" })
      .input(z.object({ conversationId: s.Uuid, note: z.string().max(1000).nullable().optional() }))
      .output(s.AssistantConversation),
    takeOver: oc
      .route({ method: "POST", path: "/assistant/conversations/{conversationId}/takeover", summary: "Take the conversation over; the member sees \"AI paused\" (admins, moderators, the agent's owner)" })
      .input(z.object({ conversationId: s.Uuid }))
      .output(s.AssistantConversation),
    handBack: oc
      .route({ method: "POST", path: "/assistant/conversations/{conversationId}/handback", summary: "Hand the conversation back to the agent" })
      .input(z.object({ conversationId: s.Uuid }))
      .output(s.AssistantConversation),
    inbox: oc
      .route({ method: "GET", path: "/assistant/inbox", summary: "The AI inbox: conversations with the community's agents (admins and moderators; owners see their agents')" })
      .input(s.Cursor.extend({ status: z.enum(["handed_off", "human", "ai", "all"]).default("handed_off"), agentId: s.Uuid.optional() }))
      .output(s.page(s.AssistantConversation)),
  },
  /** Workflows (#17, P2): a trigger and one agent action; content changes land as suggestions or approval cards. */
  workflows: {
    list: oc
      .route({ method: "GET", path: "/workflows", summary: "Workflows with run counts, and which actions go with which trigger (human admins)" })
      .output(z.object({ items: z.array(s.Workflow), actions: z.record(z.string(), z.array(z.string())) })),
    create: oc
      .route({ method: "POST", path: "/workflows", summary: "Create a workflow (human admins)" })
      .input(z.object({ name: z.string().trim().min(1).max(100), agentId: s.Uuid, trigger: s.WorkflowTrigger, action: s.WorkflowAction, enabled: z.boolean().optional() }))
      .output(s.Workflow),
    update: oc
      .route({ method: "PATCH", path: "/workflows/{workflowId}", summary: "Edit, turn on or off (human admins)" })
      .input(z.object({ workflowId: s.Uuid, name: z.string().trim().min(1).max(100).optional(), enabled: z.boolean().optional(), agentId: s.Uuid.optional(), trigger: s.WorkflowTrigger.optional(), action: s.WorkflowAction.optional() }))
      .output(s.Workflow),
    delete: oc
      .route({ method: "DELETE", path: "/workflows/{workflowId}", summary: "Delete a workflow (human admins)" })
      .input(z.object({ workflowId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    runs: oc
      .route({ method: "GET", path: "/workflows/{workflowId}/runs", summary: "The run log, newest first (human admins)" })
      .input(s.Cursor.extend({ workflowId: s.Uuid }))
      .output(s.page(s.WorkflowRun)),
  },
  notifications: {
    deleteRead: oc
      .route({ method: "DELETE", path: "/notifications/read", summary: "Delete all my read notifications" })
      .input(z.object({}))
      .output(z.object({ count: z.number().int() })),
    delete: oc
      .route({ method: "DELETE", path: "/notifications/{id}", summary: "Delete my notification" })
      .input(z.object({ id: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    list: oc
      .route({ method: "GET", path: "/notifications", summary: "My notifications, newest first, optionally one notification-center tab and/or filter chip (Mentions / Comments / Replies / Likes / Events / Messages)" })
      .input(s.Cursor.extend({ tab: s.NotificationTab.default("all"), filter: s.NotificationFilter.default("all") }))
      .output(s.page(s.Notification)),
    counts: oc
      .route({ method: "GET", path: "/notifications/counts", summary: "Unread notifications per tab, and per filter chip (`filters`)" })
      .output(
        z.object({
          inbox: z.number().int(),
          content: z.number().int(),
          mentions: z.number().int(),
          following: z.number().int(),
          moderation: z.number().int(),
          all: z.number().int(),
          filters: s.NotificationFilterCounts,
        }),
      ),
    markRead: oc
      .route({ method: "POST", path: "/notifications/read" })
      .input(z.object({ ids: z.array(s.Uuid).optional().describe("Omit to mark all as read"), tab: s.NotificationTab.optional(), filter: s.NotificationFilter.optional() }))
      .output(z.object({ ok: z.literal(true) })),
    // Its own route, not an input of `markRead`: a server that does not know it answers 404, where one that does not
    // know a `postId` input would drop it and mark everything read.
    markPostRead: oc
      .route({ method: "POST", path: "/posts/{postId}/notifications/read", summary: "Mark read my notifications about one post and its comments" })
      .input(z.object({ postId: s.Uuid }))
      .output(z.object({ ok: z.literal(true) })),
    types: oc
      .route({ method: "GET", path: "/notifications/types", summary: "Every notification type: category and whether members can turn it off" })
      .output(z.object({ items: z.array(z.object({ type: z.string(), category: s.NotificationCategory, mandatory: z.boolean(), label: z.string() })) })),
    preferences: oc
      .route({ method: "GET", path: "/notifications/preferences", summary: "My notification matrix (categories and spaces × in-app / email / push)" })
      .output(s.NotificationPreferences),
    updatePreferences: oc
      .route({ method: "PUT", path: "/notifications/preferences", summary: "Change my matrix: rows, apply to all spaces or a space group, turn everything off" })
      .input(s.UpdateNotificationPreferences)
      .output(s.NotificationPreferences),
    defaults: oc
      .route({ method: "GET", path: "/notifications/defaults", summary: "Community defaults for new members (admins)" })
      .output(s.NotificationDefaults),
    updateDefaults: oc
      .route({ method: "PUT", path: "/notifications/defaults", summary: "Set community defaults (admins)" })
      .input(
        z.object({
          categories: z.array(s.NotificationChannels.extend({ category: s.NotificationCategory })).max(20).optional(),
          spaces: z.array(s.NotificationChannels.extend({ spaceId: s.Uuid })).max(500).optional(),
        }),
      )
      .output(s.NotificationDefaults),
    resetSpace: oc
      .route({ method: "POST", path: "/notifications/defaults/spaces/{spaceId}/reset", summary: "Reset every member's new-post setting for a space to the default (admins)" })
      .input(z.object({ spaceId: s.Uuid }))
      .output(z.object({ reset: z.number().int() })),
    registerPushToken: oc
      .route({ method: "POST", path: "/notifications/push-tokens", summary: "Register this device's Expo push token (mobile, after sign-in)" })
      .input(z.object({ token: z.string().min(1).max(300), platform: z.enum(["ios", "android", "web"]) }))
      .output(z.object({ ok: z.literal(true) })),
    unregisterPushToken: oc
      .route({ method: "DELETE", path: "/notifications/push-tokens", summary: "Forget this device's push token (on sign-out)" })
      .input(z.object({ token: z.string().min(1).max(300) }))
      .output(z.object({ ok: z.literal(true) })),
    digestSettings: oc
      .route({ method: "GET", path: "/notifications/digest/settings", summary: "Weekly digest sections, title and intro (admins, or agents with digest.read)" })
      .output(s.DigestSettings),
    updateDigestSettings: oc
      .route({ method: "PUT", path: "/notifications/digest/settings", summary: "Toggle sections, edit title and intro (admins); a summarizer agent with digest.write may set the intro only" })
      .input(
        z.object({
          enabled: z.boolean().optional(),
          title: z.string().max(120).optional(),
          intro: z.string().max(2000).optional(),
          sections: s.DigestSections.partial().optional(),
        }),
      )
      .output(s.DigestSettings),
    digestPreview: oc
      .route({ method: "GET", path: "/notifications/digest/preview", summary: "This week's digest with each hot post's score; admins and digest.read agents may preview any member's" })
      .input(z.object({ actorId: s.Uuid.optional() }))
      .output(s.WeeklyDigest),
  },
  videos: {
    createUpload: oc
      .route({ method: "POST", path: "/videos", summary: "Start a lesson video upload (those who edit the course): where to send the bytes (a signed PUT, or a tus upload on Cloudflare Stream). Then complete it" })
      .input(
        z.object({
          courseId: s.Uuid,
          filename: z.string().min(1).max(255),
          contentType: z.string().min(3).max(200).describe("video/mp4, video/quicktime, video/webm or video/x-m4v"),
          size: z.number().int().min(1).describe("Bytes"),
        }),
      )
      .output(s.VideoUploadTicket),
    complete: oc
      .route({ method: "POST", path: "/videos/{videoId}/complete", summary: "Finish a video upload once the bytes are sent; storage videos are ready at once, Stream ones after processing" })
      .input(
        z.object({
          videoId: s.Uuid,
          durationSeconds: z.number().min(0).max(100_000).nullable().optional().describe("The length the browser read from the file (storage videos; Stream measures its own)"),
          thumbnailUrl: s.FileUrl.nullable().optional().describe("A poster frame the browser uploaded (purpose cover), for storage videos"),
        }),
      )
      .output(s.Video),
    get: oc
      .route({ method: "GET", path: "/videos/{videoId}", summary: "A lesson video's processing state (those who edit the course)" })
      .input(z.object({ videoId: s.Uuid }))
      .output(s.Video),
    playback: oc
      .route({ method: "GET", path: "/videos/{videoId}/playback", summary: "A short-lived address to play a video, after the access check (paid courses: buyers and grantees; free previews: anyone who can see the course). 403 with the course lock otherwise" })
      .input(z.object({ videoId: s.Uuid, lessonId: s.Uuid.optional().describe("The lesson that shows it (needed for free previews)") }))
      .output(s.VideoPlayback),
  },
  uploads: {
    create: oc
      .route({
        method: "POST",
        path: "/uploads",
        summary: "Start an upload: a signed URL to PUT the file to (agents need the uploads.create scope by name). Then complete it",
      })
      .input(
        z.object({
          purpose: s.UploadPurpose,
          contentType: z.string().min(3).max(200),
          size: z.number().int().min(1).describe("Bytes"),
          filename: z.string().min(1).max(255),
          spaceId: s.Uuid.optional().describe("post_cover, post_image, post_attachment: the space the post is in; cover: the course or event space; page_image: the course space (lesson images), none for the rules and About page (admins)"),
          roomId: s.Uuid.optional().describe("chat_attachment: the conversation"),
          lessonId: s.Uuid.optional().describe("assignment_submission: the lesson"),
          blockId: z.string().max(100).optional().describe("assignment_submission: the assignment block"),
        }),
      )
      .output(s.UploadTicket),
    complete: oc
      .route({ method: "POST", path: "/uploads/{uploadId}/complete", summary: "Finish an upload once the bytes are stored (checks size and type)" })
      .input(z.object({ uploadId: s.Uuid }))
      .output(s.Upload),
  },
  settings: settingsContract,
  oauthApps: oauthAppsContract,
  landing: landingContract,
  waitlist: waitlistContract,
};

export type Contract = typeof contract;
