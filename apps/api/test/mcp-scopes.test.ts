import { expect, test } from "bun:test";
import { coreRouter } from "../src/router";
import { MEMBER_WRITE_TOOLS, toolScope, writeProcedures } from "../src/mcp";

/**
 * OAuth scopes of MCP tools: `community:write` covers only what a member does as themselves (MEMBER_WRITE_TOOLS);
 * every other write needs `admin:write`. Every core write procedure must be classified here or in MEMBER_WRITE_TOOLS,
 * so a new one cannot slip in unreviewed. (Modules check their own procedures; see each module's mcp-scope test.)
 */

/** Core writes reviewed as administration, moderation, teaching or agent work (`admin:write`). */
const ADMIN_WRITE = new Set([
  "directory.updateSettings",
  "profileFields.create", "profileFields.update", "profileFields.delete", "profileFields.reorder", "profileFields.askMembers",
  "memberTags.create", "memberTags.update", "memberTags.delete", "memberTags.assign", "memberTags.unassign",
  "gamification.updateSettings", "gamification.resetPoints",
  "spaces.addMembers", "spaces.removeMember", "spaces.create", "spaces.update", "spaces.delete", "spaces.restore", "spaces.reorder", "spaces.updateSidebarSettings", "spaces.reviewJoinRequest",
  "courses.create", "courses.update", "courses.createSection", "courses.updateSection", "courses.deleteSection", "courses.reorderSections", "courses.createLesson", "courses.updateLesson", "courses.setTranscript", "courses.deleteLesson", "courses.reorderLessons", "courses.publish", "courses.createDiscussion", "courses.addMembers", "courses.updateMember", "courses.removeMember",
  "courseRuns.create", "courseRuns.update", "courseRuns.setWeeks", "courseRuns.createEvent", "courseRuns.attachEvent", "courseRuns.addMembers", "courseRuns.removeMember", "courseRuns.suggestApplication", "courseRuns.reviewApplication", "courseRuns.addSeats", "courseRuns.suggestSummary", "courseRuns.decideSummary", "courseRuns.recap",
  "courseOps.resetQuiz", "courseOps.setSubmissionStatus", "courseOps.comment", "courseOps.approveFeedback", "courseOps.discardFeedback", "courseOps.nudge", "courseOps.sendNudge", "courseOps.dismissNudge",
  "spaceGroups.create", "spaceGroups.update", "spaceGroups.delete", "spaceGroups.reorder",
  "accessGroups.create", "accessGroups.update", "accessGroups.delete", "accessGroups.setSpaces", "accessGroups.addMembers", "accessGroups.removeMember",
  "members.setFields", "members.revealImported", "members.setStatus", "members.setRole", "members.setRestrictions", "members.warn",
  "invites.create", "invites.revoke", "invites.email",
  "onboarding.update", "onboarding.updateSettings",
  "community.updateRules", "community.updateSettings", "community.createLink", "community.updateLink", "community.deleteLink",
  "join.suggest", "join.review", "join.updateSettings",
  "posts.update", "posts.moderate", "posts.move", "posts.changeAuthor", "posts.publish", "posts.suggest", "posts.reviewSuggestion",
  "polls.set",
  "topics.create", "topics.update", "topics.delete",
  "comments.delete", "comments.acceptAnswer",
  "agents.create", "agents.update", "agents.updatePolicy", "agents.issueKey", "agents.revokeKey", "agents.createWebhook", "agents.updateWebhook", "agents.deleteWebhook", "agents.pingWebhook", "agents.decideDmRequest", "agents.requestDm",
  "assistant.takeOver", "assistant.handBack",
  "workflows.create", "workflows.update", "workflows.delete",
  "import.post", "import.postBody", "import.comment", "import.commentBody", "import.member", "import.spaceMembers", "import.event", "import.rsvps", "import.course", "import.courseSection", "import.lesson",
  "reactions.updateSettings",
  "chat.pin", "chat.updateCommunitySettings", "chat.setMemberDms",
  "reports.review",
  "moderation.decide", "moderation.remove", "moderation.undo", "moderation.restore", "moderation.updateSettings", "moderation.suggest",
  "live.start", "live.end", "live.setRole", "live.remove", "live.allow",
  "events.create", "events.update", "events.delete", "events.invite", "events.createReminder", "events.updateReminder", "events.deleteReminder",
  "notifications.updateDefaults", "notifications.resetSpace", "notifications.updateDigestSettings",
  "videos.createUpload", "videos.complete",
  "settings.email.set", "settings.email.test", "settings.storage.set", "settings.storage.test", "settings.payments.set", "settings.payments.test", "settings.brand.set", "settings.live.set", "settings.live.test", "settings.auth.set", "settings.site.set",
  "landing.saveDraft", "landing.publish", "landing.unpublish", "landing.uploadAsset",
  "waitlist.invite", "waitlist.remove", "waitlist.resendConfirmation", "waitlist.setLaunchMode",
  "oauthApps.revoke",
]);

const writes = writeProcedures(coreRouter);

test("every core write procedure is classified, and gets the scope its class says", () => {
  const unclassified = writes.map((w) => w.name).filter((n) => !MEMBER_WRITE_TOOLS.has(n) && !ADMIN_WRITE.has(n));
  expect(unclassified).toEqual([]);
  expect([...ADMIN_WRITE].filter((n) => MEMBER_WRITE_TOOLS.has(n))).toEqual([]);
  for (const w of writes) expect([w.name, toolScope(w.path, w.route)]).toEqual([w.name, MEMBER_WRITE_TOOLS.has(w.name) ? "community:write" : "admin:write"]);
  // No stale entries: every listed core tool exists (module tools are checked by the modules).
  const names = new Set(writes.map((w) => w.name));
  expect([...MEMBER_WRITE_TOOLS, ...ADMIN_WRITE].filter((n) => n.split(".")[0]! in coreRouter && !names.has(n))).toEqual([]);
});

test("space and course administration needs admin:write, whatever the namespace", () => {
  const scope = (name: string) => {
    const w = writes.find((x) => x.name === name)!;
    return toolScope(w.path, w.route);
  };
  for (const name of ["spaces.delete", "spaces.update", "spaces.addMembers", "spaces.removeMember", "courses.create", "courses.update", "courses.addMembers", "courses.removeMember", "courses.updateLesson", "courseRuns.create", "events.delete", "live.start"]) {
    expect([name, scope(name)]).toEqual([name, "admin:write"]);
  }
  for (const name of ["posts.create", "comments.create", "reactions.toggle", "events.rsvp", "me.updateProfile", "courses.complete", "chat.send", "notifications.markRead", "notifications.markPostRead"]) {
    expect([name, scope(name)]).toEqual([name, "community:write"]);
  }
});

test("landing pages and the waitlist are administration, reads included (they hold drafts and people's emails)", () => {
  const route = (method: string) => ({ method, summary: "" });
  for (const p of [["landing", "get"], ["landing", "preview"], ["waitlist", "list"], ["waitlist", "exportCsv"]]) expect([p.join("."), toolScope(p, route("GET"))]).toEqual([p.join("."), "admin:read"]);
});
