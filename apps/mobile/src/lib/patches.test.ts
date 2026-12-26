import { expect, test } from "bun:test";
import { flagPatch, memberFollowPatch, patchTree, pollPatch, reactionPatch, rsvpOnJoin, rsvpPatch } from "./patches";

const when = new Date("2026-05-01T10:00:00Z");

test("a like changes every copy of the post and leaves the rest the same objects", () => {
  const other = { id: "p2", reactions: [], createdAt: when };
  const data = { pages: [{ items: [{ id: "p1", reactions: [], createdAt: when }, other] }], pageParams: [undefined] };
  const liked = patchTree(data, reactionPatch("p1", "👍", true));
  expect(liked.pages[0]!.items[0]!.reactions as unknown[]).toEqual([{ emoji: "👍", count: 1, reactedByMe: true }]);
  expect(liked.pages[0]!.items[1]).toBe(other);
  expect(liked.pages[0]!.items[0]!.createdAt).toBe(when);
  expect(patchTree(liked, reactionPatch("p1", "👍", true))).toBe(liked);
  expect(patchTree(liked, reactionPatch("p1", "👍", false)).pages[0]!.items[0]!.reactions).toEqual([]);
});

test("hidden likes stay hidden: no count appears, and none becomes zero", () => {
  const post = { id: "p1", likeCount: null, reactions: [] as unknown[] };
  const liked = patchTree(post, reactionPatch("p1", "👍", true));
  expect(liked).toEqual({ id: "p1", likeCount: null, reactions: [{ emoji: "👍", count: null, reactedByMe: true }] });
  expect(patchTree(liked, reactionPatch("p1", "👍", false))).toEqual(post);
  const counted = patchTree({ id: "p1", likeCount: 2, reactions: [{ emoji: "👍", count: 2, reactedByMe: false }] }, reactionPatch("p1", "👍", true));
  expect(counted.likeCount).toBe(3);
});

test("save, follow and vote set a state that can be put back exactly", () => {
  const post = { id: "p1", bookmarked: false, poll: { totalVotes: 2, options: [{ id: "a", votes: 2 }, { id: "b", votes: 0 }], myVote: null } };
  expect(patchTree(post, flagPatch("p1", "bookmarked", true)).bookmarked).toBe(true);
  const voted = patchTree(post, pollPatch("p1", "b", when));
  expect(voted.poll.totalVotes).toBe(3);
  expect(voted.poll.options.map((o) => o.votes)).toEqual([2, 1]);
  const back = patchTree(voted, pollPatch("p1", null));
  expect(back.poll).toEqual(post.poll);
  const row = { actor: { id: "m1" }, isFollowing: false, followerCount: 4 };
  expect(patchTree([row], memberFollowPatch("m1", true))[0]).toMatchObject({ isFollowing: true, followerCount: 5 });
});

test("going to a full event is the waitlist, and leaving gives the seat back", () => {
  const event = { id: "e1", full: true, goingCount: 10, waitlistCount: 0, viewer: { rsvp: null } };
  const waiting = patchTree(event, rsvpPatch("e1", rsvpOnJoin(event)));
  expect(waiting).toMatchObject({ goingCount: 10, waitlistCount: 1, viewer: { rsvp: "waitlist" } });
  expect(patchTree(waiting, rsvpPatch("e1", null))).toMatchObject({ goingCount: 10, waitlistCount: 0, viewer: { rsvp: null } });
  expect(patchTree({ id: "e1", event: { rsvp: null } }, rsvpPatch("e1", "going")).event.rsvp as string | null).toBe("going");
});

test("a refused \"Can't go\" on a full event puts back exactly what was there", () => {
  const event = { id: "e1", full: true, goingCount: 10, waitlistCount: 2, viewer: { rsvp: "going" } };
  const left = patchTree(event, rsvpPatch("e1", "not_going"));
  expect(left).toMatchObject({ goingCount: 9, waitlistCount: 2, viewer: { rsvp: "not_going" } });
  expect(patchTree(left, rsvpPatch("e1", "going"))).toEqual(event);
  const waiting = { ...event, viewer: { rsvp: "waitlist" } };
  expect(patchTree(patchTree(waiting, rsvpPatch("e1", "not_going")), rsvpPatch("e1", "waitlist"))).toEqual(waiting);
});
